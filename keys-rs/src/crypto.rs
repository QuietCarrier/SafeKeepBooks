//! Data-key wrapping and file encryption.
//!
//! The wrap format matches `server/logicethos_zk/crypto.py`: AES-256-GCM of the
//! 32-byte data key, nonce || ciphertext || tag, associated data `logicethos-dek`.
//! Files use the same LEZK chunked framing as `encrypt()` in that module.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use bip39::{Language, Mnemonic};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;

pub const DEK_LEN: usize = 32;
const CHUNK: usize = 256 * 1024;
const MAGIC: &[u8] = b"LEZK";
const WRAP_AAD: &[u8] = b"logicethos-dek";

pub fn random_bytes(len: usize) -> Vec<u8> {
    let mut buf = vec![0u8; len];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    buf
}

pub fn generate_dek() -> [u8; DEK_LEN] {
    let mut dek = [0u8; DEK_LEN];
    rand::rngs::OsRng.fill_bytes(&mut dek);
    dek
}

pub fn generate_phrase() -> String {
    let mut entropy = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut entropy);
    Mnemonic::from_entropy(&entropy)
        .expect("32 bytes is valid BIP39 entropy")
        .to_string()
}

pub fn phrase_kek(phrase: &str) -> Result<[u8; DEK_LEN], String> {
    let mnemonic = Mnemonic::parse_in_normalized(Language::English, phrase.trim())
        .map_err(|err| format!("Recovery phrase is not valid: {err}"))?;
    let seed = mnemonic.to_seed("");
    let mut kek = [0u8; DEK_LEN];
    kek.copy_from_slice(&seed[..DEK_LEN]);
    Ok(kek)
}

/// RFC 9106 second recommended parameter set: 64 MiB, t=3, p=4.
pub fn argon2id(password: &str, salt: &[u8]) -> Result<[u8; DEK_LEN], String> {
    let params = Params::new(64 * 1024, 3, 4, Some(DEK_LEN))
        .map_err(|err| format!("Argon2 parameters: {err}"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; DEK_LEN];
    argon
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|err| format!("Argon2id: {err}"))?;
    Ok(out)
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct Wrap {
    pub nonce: String,
    pub ciphertext: String,
}

pub fn wrap_key(dek: &[u8], kek: &[u8]) -> Result<Wrap, String> {
    if kek.len() != DEK_LEN {
        return Err("Key-encryption key must be 32 bytes".into());
    }
    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|err| err.to_string())?;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload { msg: dek, aad: WRAP_AAD },
        )
        .map_err(|_| "Could not wrap the data key".to_string())?;
    Ok(Wrap {
        nonce: hex::encode(nonce_bytes),
        ciphertext: hex::encode(sealed),
    })
}

pub fn unwrap_key(wrap: &Wrap, kek: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(kek).map_err(|err| err.to_string())?;
    let nonce = hex::decode(&wrap.nonce).map_err(|err| err.to_string())?;
    let ct = hex::decode(&wrap.ciphertext).map_err(|err| err.to_string())?;
    cipher
        .decrypt(Nonce::from_slice(&nonce), Payload { msg: &ct, aad: WRAP_AAD })
        .map_err(|_| "Could not unwrap the data key. The password or key does not match.".to_string())
}

pub fn hmac_sha256(key: &[u8], salt: &[u8]) -> Vec<u8> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(salt);
    mac.finalize().into_bytes().to_vec()
}

pub fn encrypt(dek: &[u8], plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(dek).map_err(|err| err.to_string())?;
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.push(1);
    out.extend_from_slice(&(aad.len() as u32).to_be_bytes());
    out.extend_from_slice(aad);
    let mut start = 0usize;
    loop {
        let end = (start + CHUNK).min(plaintext.len());
        let chunk = if plaintext.is_empty() { &[][..] } else { &plaintext[start..end] };
        let mut nonce_bytes = [0u8; 12];
        rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
        let mut chunk_aad = aad.to_vec();
        chunk_aad.extend_from_slice(&(start as u32).to_be_bytes());
        let sealed = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload { msg: chunk, aad: &chunk_aad },
            )
            .map_err(|_| "Could not encrypt".to_string())?;
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&(sealed.len() as u32).to_be_bytes());
        out.extend_from_slice(&sealed);
        if plaintext.is_empty() || end == plaintext.len() {
            break;
        }
        start = end;
    }
    Ok(out)
}

pub fn decrypt(dek: &[u8], blob: &[u8], aad: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() < 9 || &blob[..4] != MAGIC || blob[4] != 1 {
        return Err("Not a MySecureERP encrypted file".into());
    }
    let aad_len = u32::from_be_bytes(blob[5..9].try_into().unwrap()) as usize;
    if blob.len() < 9 + aad_len {
        return Err("Encrypted file is truncated".into());
    }
    let stored = &blob[9..9 + aad_len];
    if stored != aad {
        return Err("Encrypted file is not the kind we expected".into());
    }
    let cipher = Aes256Gcm::new_from_slice(dek).map_err(|err| err.to_string())?;
    let mut offset = 9 + aad_len;
    let mut start = 0usize;
    let mut plain = Vec::new();
    while offset < blob.len() {
        if blob.len() < offset + 16 {
            return Err("Encrypted file is truncated".into());
        }
        let nonce = &blob[offset..offset + 12];
        offset += 12;
        let length = u32::from_be_bytes(blob[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        if blob.len() < offset + length {
            return Err("Encrypted file is truncated".into());
        }
        let sealed = &blob[offset..offset + length];
        offset += length;
        let mut chunk_aad = aad.to_vec();
        chunk_aad.extend_from_slice(&(start as u32).to_be_bytes());
        let chunk = cipher
            .decrypt(Nonce::from_slice(nonce), Payload { msg: sealed, aad: &chunk_aad })
            .map_err(|_| "Could not decrypt. The data key does not match this file.".to_string())?;
        plain.extend_from_slice(&chunk);
        start += CHUNK;
    }
    Ok(plain)
}

pub fn seal_tree(dek: &[u8], root: &Path) -> Result<usize, String> {
    if !root.exists() {
        fs::create_dir_all(root).map_err(|err| err.to_string())?;
        return Ok(0);
    }
    let mut count = 0;
    let mut files = Vec::new();
    collect_files(root, &mut files)?;
    for path in files {
        if path.extension().and_then(|ext| ext.to_str()) == Some("leenc") {
            continue;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name == "keystore.json" || name == "device.key" || name == "pending-phrase" || name == "soft-fido.json" {
            continue;
        }
        let mut plain = Vec::new();
        File::open(&path).and_then(|mut f| f.read_to_end(&mut plain)).map_err(|err| err.to_string())?;
        let sealed = encrypt(dek, &plain, b"file")?;
        let dest = path.with_extension(match path.extension() {
            Some(ext) => format!("{}.leenc", ext.to_string_lossy()),
            None => "leenc".into(),
        });
        {
            let mut out = File::create(&dest).map_err(|err| err.to_string())?;
            out.write_all(&sealed).map_err(|err| err.to_string())?;
        }
        fs::remove_file(&path).map_err(|err| err.to_string())?;
        count += 1;
    }
    Ok(count)
}

pub fn open_tree(dek: &[u8], root: &Path) -> Result<usize, String> {
    if !root.exists() {
        return Ok(0);
    }
    let mut files = Vec::new();
    collect_files(root, &mut files)?;
    let mut count = 0;
    for path in files {
        if path.extension().and_then(|ext| ext.to_str()) != Some("leenc") {
            continue;
        }
        let mut blob = Vec::new();
        File::open(&path).and_then(|mut f| f.read_to_end(&mut blob)).map_err(|err| err.to_string())?;
        let plain = decrypt(dek, &blob, b"file")?;
        let dest = unsealed_path(&path);
        {
            let mut out = File::create(&dest).map_err(|err| err.to_string())?;
            out.write_all(&plain).map_err(|err| err.to_string())?;
        }
        fs::remove_file(&path).map_err(|err| err.to_string())?;
        count += 1;
    }
    Ok(count)
}

fn unsealed_path(path: &Path) -> std::path::PathBuf {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file.leenc");
    let stripped = name.trim_end_matches(".leenc");
    path.with_file_name(stripped)
}

fn collect_files(root: &Path, out: &mut Vec<std::path::PathBuf>) -> Result<(), String> {
    if root.is_file() {
        out.push(root.to_path_buf());
        return Ok(());
    }
    for entry in fs::read_dir(root).map_err(|err| err.to_string())? {
        let entry = entry.map_err(|err| err.to_string())?;
        let path = entry.path();
        if path.is_dir() {
            collect_files(&path, out)?;
        } else {
            out.push(path);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bip39_official_vector() {
        let phrase = Mnemonic::from_entropy(&[0u8; 16]).unwrap().to_string();
        assert_eq!(
            phrase,
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        );
        let seed = Mnemonic::parse_in_normalized(Language::English, &phrase)
            .unwrap()
            .to_seed("TREZOR");
        assert_eq!(
            hex::encode(seed),
            "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04"
        );
    }

    #[test]
    fn wrap_and_file_round_trip() {
        let dek = generate_dek();
        let kek = generate_dek();
        let wrap = wrap_key(&dek, &kek).unwrap();
        assert_eq!(unwrap_key(&wrap, &kek).unwrap(), dek);
        let blob = encrypt(&dek, b"CUSTOMER-PLAINTEXT-MARKER", b"file").unwrap();
        assert!(!blob.windows(8).any(|w| w == b"CUSTOMER"));
        assert_eq!(decrypt(&dek, &blob, b"file").unwrap(), b"CUSTOMER-PLAINTEXT-MARKER");
    }
}
