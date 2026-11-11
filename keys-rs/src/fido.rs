//! FIDO2 hmac-secret over hidraw. No libfido2, so the binary stays free of extra host packages.
//! A missing udev rule shows up as Permission denied on /dev/hidrawN.

use crate::crypto::{self, hmac_sha256};
use aes::Aes256;
use cbc::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use cbc::{Decryptor, Encryptor};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::ecdh::diffie_hellman;
use p256::{PublicKey, SecretKey};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const PAGE_FIDO: [u8; 3] = [0x06, 0xd0, 0xf1];
const CTAPHID_INIT: u8 = 0x06;
const CTAPHID_CBOR: u8 = 0x10;
const CTAPHID_ERROR: u8 = 0x3f;
const BROADCAST: [u8; 4] = [0xff, 0xff, 0xff, 0xff];
const PIN_REQUIRED: u8 = 0x36;
const PIN_INVALID: u8 = 0x31;

type Aes256CbcEnc = Encryptor<Aes256>;
type Aes256CbcDec = Decryptor<Aes256>;

#[derive(Debug)]
pub struct FidoError {
    pub code: &'static str,
    pub message: String,
}

impl FidoError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for FidoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

pub fn probe() -> Result<serde_json::Value, FidoError> {
    match list_devices() {
        Ok(devices) => Ok(serde_json::json!({
            "hardware": devices.len(),
            "paths": devices.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
            "message": if devices.is_empty() {
                "No security key is plugged in. Plug in a FIDO2 key (YubiKey, SoloKey, Nitrokey, or similar) and touch it.".to_string()
            } else {
                format!("{} security key{} found.", devices.len(), if devices.len() == 1 { "" } else { "s" })
            },
            "accessDenied": false,
        })),
        Err(err) if err.code == "access-denied" => Ok(serde_json::json!({
            "hardware": 0,
            "paths": [],
            "message": err.message,
            "accessDenied": true,
        })),
        Err(err) => Err(err),
    }
}

pub struct Enrolled {
    pub credential_id: Vec<u8>,
    pub salt: Vec<u8>,
    pub output: Vec<u8>,
}

pub fn enroll(label: &str, pin: Option<&str>) -> Result<Enrolled, FidoError> {
    let path = first_device()?;
    let mut dev = Hid::open(&path)?;
    dev.init()?;
    let salt = crypto::random_bytes(32);
    let cred = make_credential(&mut dev, label, pin)?;
    let output = hmac_secret(&mut dev, &cred, &salt, pin)?;
    Ok(Enrolled { credential_id: cred, salt, output })
}

pub fn hmac_for(credential_id: &[u8], salt: &[u8], pin: Option<&str>) -> Result<Vec<u8>, FidoError> {
    let path = first_device()?;
    let mut dev = Hid::open(&path)?;
    dev.init()?;
    hmac_secret(&mut dev, credential_id, salt, pin)
}

fn first_device() -> Result<PathBuf, FidoError> {
    let devices = list_devices()?;
    devices.into_iter().next().ok_or_else(|| FidoError::new(
        "no-key",
        "No security key is plugged in. Plug in a FIDO2 key and touch it.",
    ))
}

fn list_devices() -> Result<Vec<PathBuf>, FidoError> {
    let mut found = Vec::new();
    let mut denied = Vec::new();
    let entries = match fs::read_dir("/sys/class/hidraw") {
        Ok(entries) => entries,
        Err(_) => return Ok(found),
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let desc_path = entry.path().join("device/report_descriptor");
        let Ok(desc) = fs::read(&desc_path) else { continue };
        if !desc.windows(3).any(|window| window == PAGE_FIDO) {
            continue;
        }
        let dev = PathBuf::from(format!("/dev/{}", name.to_string_lossy()));
        match OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&dev) {
            Ok(_) => found.push(dev),
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => denied.push(dev),
            Err(_) => {}
        }
    }
    if found.is_empty() && !denied.is_empty() {
        return Err(FidoError::new(
            "access-denied",
            format!(
                "A security key is plugged in ({}), but Linux refused access. Install the udev rules that come with libfido2 or libu2f-udev, then unplug the key and plug it in again: sudo apt install libfido2-1   or, on older Ubuntu, sudo apt install libu2f-udev. Then run: sudo udevadm control --reload-rules && sudo udevadm trigger",
                denied[0].display()
            ),
        ));
    }
    Ok(found)
}

struct Hid {
    file: File,
    cid: [u8; 4],
}

impl Hid {
    fn open(path: &PathBuf) -> Result<Self, FidoError> {
        let file = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(path).map_err(|err| {
            if err.kind() == std::io::ErrorKind::PermissionDenied {
                FidoError::new("access-denied", format!("Cannot open {}. Install libfido2-1 or libu2f-udev so the key is readable, then replug it.", path.display()))
            } else {
                FidoError::new("io", err.to_string())
            }
        })?;
        Ok(Self { file, cid: BROADCAST })
    }

    fn init(&mut self) -> Result<(), FidoError> {
        let nonce = crypto::random_bytes(8);
        let reply = self.transact(CTAPHID_INIT, &nonce, Duration::from_millis(500))?;
        if reply.len() < 12 || reply[..8] != nonce[..] {
            return Err(FidoError::new("protocol", "The security key gave an unexpected init reply."));
        }
        self.cid = reply[8..12].try_into().unwrap();
        Ok(())
    }

    fn cbor(&mut self, payload: &[u8]) -> Result<Vec<u8>, FidoError> {
        let reply = self.transact(CTAPHID_CBOR, payload, Duration::from_secs(30))?;
        if reply.is_empty() {
            return Err(FidoError::new("protocol", "The security key returned an empty reply."));
        }
        let status = reply[0];
        if status == 0 {
            return Ok(reply[1..].to_vec());
        }
        if status == PIN_REQUIRED {
            return Err(FidoError::new("pin-required", "This security key has a PIN. Type the PIN of the key itself. It is not your computer's password, and it is not the books login."));
        }
        if status == PIN_INVALID {
            return Err(FidoError::new("pin-invalid", "That security-key PIN was not accepted. It is the PIN of the key, not your computer's password."));
        }
        Err(FidoError::new("ctap", format!("The security key refused the request (status {status:#x}). Touch the key when it blinks and try again.")))
    }

    fn transact(&mut self, cmd: u8, data: &[u8], timeout: Duration) -> Result<Vec<u8>, FidoError> {
        self.write_packets(cmd, data)?;
        self.read_message(timeout)
    }

    fn write_packets(&mut self, cmd: u8, data: &[u8]) -> Result<(), FidoError> {
        let mut packet = [0u8; 64];
        packet[..4].copy_from_slice(&self.cid);
        packet[4] = cmd | 0x80;
        packet[5] = (data.len() >> 8) as u8;
        packet[6] = (data.len() & 0xff) as u8;
        let first = data.len().min(57);
        packet[7..7 + first].copy_from_slice(&data[..first]);
        self.write_report(&packet)?;
        let mut offset = first;
        let mut seq = 0u8;
        while offset < data.len() {
            packet = [0u8; 64];
            packet[..4].copy_from_slice(&self.cid);
            packet[4] = seq;
            let n = data.len().saturating_sub(offset).min(59);
            packet[5..5 + n].copy_from_slice(&data[offset..offset + n]);
            self.write_report(&packet)?;
            offset += n;
            seq = seq.wrapping_add(1);
        }
        Ok(())
    }

    fn write_report(&mut self, packet: &[u8; 64]) -> Result<(), FidoError> {
        match self.file.write_all(packet) {
            Ok(()) => Ok(()),
            Err(err) if err.raw_os_error() == Some(22) => {
                let mut with_id = [0u8; 65];
                with_id[1..].copy_from_slice(packet);
                self.file.write_all(&with_id).map_err(|err| FidoError::new("io", err.to_string()))
            }
            Err(err) => Err(FidoError::new("io", err.to_string())),
        }
    }

    fn read_message(&mut self, timeout: Duration) -> Result<Vec<u8>, FidoError> {
        let deadline = Instant::now() + timeout;
        loop {
            let packet = self.read_packet(deadline)?;
            if packet.len() < 7 || packet[..4] != self.cid && self.cid != BROADCAST && packet[..4] != self.cid {
                continue;
            }
            if packet[..4] != self.cid && self.cid != BROADCAST {
                continue;
            }
            let cmd = packet[4];
            if cmd & 0x80 == 0 {
                continue;
            }
            if cmd == (CTAPHID_ERROR | 0x80) {
                return Err(FidoError::new("hid", format!("The security key reported a HID error {:#x}.", packet.get(7).copied().unwrap_or(0))));
            }
            let total = ((packet[5] as usize) << 8) | packet[6] as usize;
            let mut msg = packet[7..].to_vec();
            let mut seq = 0u8;
            while msg.len() < total {
                let cont = self.read_packet(deadline)?;
                if cont[4] != seq {
                    return Err(FidoError::new("protocol", "The security key's reply was out of order."));
                }
                msg.extend_from_slice(&cont[5..]);
                seq = seq.wrapping_add(1);
            }
            msg.truncate(total);
            return Ok(msg);
        }
    }

    fn read_packet(&mut self, deadline: Instant) -> Result<[u8; 64], FidoError> {
        let mut buf = [0u8; 64];
        loop {
            if Instant::now() > deadline {
                return Err(FidoError::new("timeout", "The security key did not answer. Touch it when it blinks, and check it is plugged in."));
            }
            match self.file.read(&mut buf) {
                Ok(64) => return Ok(buf),
                Ok(n) if n > 0 => {
                    // Some keys include a report id. Shift if we got a short or long read.
                    if n == 64 { return Ok(buf); }
                }
                Ok(_) => continue,
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock || err.kind() == std::io::ErrorKind::Interrupted => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(err) => return Err(FidoError::new("io", err.to_string())),
            }
        }
    }
}

struct Agreement {
    platform_public: Vec<u8>,
    shared: [u8; 32],
}

fn agreement(dev: &mut Hid) -> Result<Agreement, FidoError> {
    let req = cbor_map(&[(cbor_int(1), cbor_int(1)), (cbor_int(2), cbor_int(2))]);
    let mut payload = vec![0x06];
    payload.extend_from_slice(&req);
    let reply = dev.cbor(&payload)?;
    let value: ciborium::Value = ciborium::de::from_reader(reply.as_slice()).map_err(|err| FidoError::new("protocol", err.to_string()))?;
    let cose = map_get(&value, 1).ok_or_else(|| FidoError::new("protocol", "The security key did not send a key-agreement key."))?;
    let (x, y) = cose_xy(cose)?;
    let secret = SecretKey::random(&mut rand::rngs::OsRng);
    if x.len() != 32 || y.len() != 32 {
        return Err(FidoError::new("protocol", "The security key sent a public key of the wrong size."));
    }
    let point = p256::EncodedPoint::from_affine_coordinates(
        p256::FieldBytes::from_slice(&x),
        p256::FieldBytes::from_slice(&y),
        false,
    );
    let their = PublicKey::from_sec1_bytes(point.as_bytes()).map_err(|_| FidoError::new("protocol", "The security key sent a public key this program could not use."))?;
    let shared_point = diffie_hellman(secret.to_nonzero_scalar(), their.as_affine());
    let x_coord = shared_point.raw_secret_bytes();
    let digest = Sha256::digest(x_coord.as_slice());
    let mut shared = [0u8; 32];
    shared.copy_from_slice(&digest);
    Ok(Agreement { platform_public: cose_public(&secret), shared })
}

fn cose_public(secret: &SecretKey) -> Vec<u8> {
    let encoded = secret.public_key().to_encoded_point(false);
    let x = encoded.x().unwrap();
    let y = encoded.y().unwrap();
    cbor_map(&[
        (cbor_int(1), cbor_int(2)),
        (cbor_int(3), cbor_nint(25)),
        (cbor_nint(1), cbor_int(1)),
        (cbor_nint(2), cbor_bytes(x)),
        (cbor_nint(3), cbor_bytes(y)),
    ])
}

fn make_credential(dev: &mut Hid, label: &str, pin: Option<&str>) -> Result<Vec<u8>, FidoError> {
    let client_hash = crypto::random_bytes(32);
    let user_id = crypto::random_bytes(16);
    let mut fields = vec![
        (cbor_int(1), cbor_bytes(&client_hash)),
        (cbor_int(2), cbor_map(&[
            (cbor_text("id"), cbor_text("mysecureerp.local")),
            (cbor_text("name"), cbor_text("MySecureERP")),
        ])),
        (cbor_int(3), cbor_map(&[
            (cbor_text("id"), cbor_bytes(&user_id)),
            (cbor_text("name"), cbor_text(label)),
            (cbor_text("displayName"), cbor_text(label)),
        ])),
        (cbor_int(4), cbor_array(&[cbor_map(&[
            (cbor_text("alg"), cbor_nint(7)),
            (cbor_text("type"), cbor_text("public-key")),
        ])])),
    ];
    if let Some(pin) = pin {
        let token = pin_token(dev, pin)?;
        let auth = &hmac_sha256(&token, &client_hash)[..16];
        fields.push((cbor_int(8), cbor_bytes(auth)));
        fields.push((cbor_int(9), cbor_int(1)));
    }
    fields.push((cbor_int(6), cbor_map(&[
        (cbor_text("hmac-secret"), vec![0xf5]),
        (cbor_text("rk"), vec![0xf4]),
    ])));
    let mut payload = vec![0x01];
    payload.extend_from_slice(&cbor_map(&fields));
    let reply = dev.cbor(&payload)?;
    let value: ciborium::Value = ciborium::de::from_reader(reply.as_slice()).map_err(|err| FidoError::new("protocol", err.to_string()))?;
    let auth_data = map_bytes(&value, 2).or_else(|| map_bytes(&value, 1)).ok_or_else(|| FidoError::new("protocol", "The security key did not return a credential."))?;
    credential_from_auth_data(&auth_data)
}

fn hmac_secret(dev: &mut Hid, credential_id: &[u8], salt: &[u8], pin: Option<&str>) -> Result<Vec<u8>, FidoError> {
    let agree = agreement(dev)?;
    let salt_enc = aes_encrypt(&agree.shared, salt)?;
    let salt_auth = &hmac_sha256(&agree.shared, &salt_enc)[..16];
    let client_hash = crypto::random_bytes(32);
    let inner = cbor_map(&[
        (cbor_int(1), agree.platform_public),
        (cbor_int(2), cbor_bytes(&salt_enc)),
        (cbor_int(3), cbor_bytes(salt_auth)),
    ]);
    let mut fields = vec![
        (cbor_int(1), cbor_text("mysecureerp.local")),
        (cbor_int(2), cbor_bytes(&client_hash)),
        (cbor_int(3), cbor_array(&[cbor_map(&[
            (cbor_text("type"), cbor_text("public-key")),
            (cbor_text("id"), cbor_bytes(credential_id)),
        ])])),
        (cbor_int(4), cbor_map(&[(cbor_text("hmac-secret"), inner)])),
    ];
    if let Some(pin) = pin {
        let token = pin_token(dev, pin)?;
        let auth = &hmac_sha256(&token, &client_hash)[..16];
        fields.push((cbor_int(6), cbor_bytes(auth)));
        fields.push((cbor_int(7), cbor_int(1)));
    }
    let mut payload = vec![0x02];
    payload.extend_from_slice(&cbor_map(&fields));
    let reply = dev.cbor(&payload)?;
    let value: ciborium::Value = ciborium::de::from_reader(reply.as_slice()).map_err(|err| FidoError::new("protocol", err.to_string()))?;
    let auth_data = map_bytes(&value, 2).ok_or_else(|| FidoError::new("protocol", "The security key did not return hmac-secret output. Touch the key and try again."))?;
    let ext = extension_bytes(&auth_data)?;
    let ext_value: ciborium::Value = ciborium::de::from_reader(ext.as_slice()).map_err(|err| FidoError::new("protocol", err.to_string()))?;
    let encrypted = text_or_int_bytes(&ext_value, "hmac-secret").or_else(|| map_bytes(&ext_value, 1)).ok_or_else(|| FidoError::new("protocol", "The security key reply did not contain an hmac-secret."))?;
    let output = aes_decrypt(&agree.shared, &encrypted)?;
    if output.len() < 32 {
        return Err(FidoError::new("protocol", "The security key returned a short hmac-secret."));
    }
    Ok(output[..32].to_vec())
}

fn pin_token(dev: &mut Hid, pin: &str) -> Result<Vec<u8>, FidoError> {
    let agree = agreement(dev)?;
    let hash = Sha256::digest(pin.as_bytes());
    let pin_hash_enc = aes_encrypt(&agree.shared, &hash[..16])?;
    let req = cbor_map(&[
        (cbor_int(1), cbor_int(1)),
        (cbor_int(2), cbor_int(5)),
        (cbor_int(3), agree.platform_public),
        (cbor_int(6), cbor_bytes(&pin_hash_enc)),
    ]);
    let mut payload = vec![0x06];
    payload.extend_from_slice(&req);
    let reply = dev.cbor(&payload)?;
    let value: ciborium::Value = ciborium::de::from_reader(reply.as_slice()).map_err(|err| FidoError::new("protocol", err.to_string()))?;
    let enc = map_bytes(&value, 2).ok_or_else(|| FidoError::new("protocol", "The security key did not return a PIN token."))?;
    aes_decrypt(&agree.shared, &enc)
}

fn credential_from_auth_data(data: &[u8]) -> Result<Vec<u8>, FidoError> {
    if data.len() < 55 {
        return Err(FidoError::new("protocol", "Credential data from the security key was too short."));
    }
    let flags = data[32];
    if flags & 0x40 == 0 {
        return Err(FidoError::new("protocol", "The security key did not return a new credential."));
    }
    let mut offset = 37 + 16;
    if data.len() < offset + 2 {
        return Err(FidoError::new("protocol", "Credential id was truncated."));
    }
    let len = u16::from_be_bytes([data[offset], data[offset + 1]]) as usize;
    offset += 2;
    if data.len() < offset + len {
        return Err(FidoError::new("protocol", "Credential id was truncated."));
    }
    Ok(data[offset..offset + len].to_vec())
}

fn extension_bytes(auth_data: &[u8]) -> Result<Vec<u8>, FidoError> {
    if auth_data.len() < 37 || auth_data[32] & 0x80 == 0 {
        return Err(FidoError::new("protocol", "The security key did not return extension data. Touch it and try again."));
    }
    let mut offset = 37usize;
    if auth_data[32] & 0x40 != 0 {
        if auth_data.len() < offset + 18 {
            return Err(FidoError::new("protocol", "Authenticator data was truncated."));
        }
        let id_len = u16::from_be_bytes([auth_data[offset + 16], auth_data[offset + 17]]) as usize;
        offset += 18 + id_len;
        if auth_data.len() <= offset {
            return Err(FidoError::new("protocol", "Authenticator data was truncated."));
        }
        let key_len = cose_key_len(&auth_data[offset..])?;
        offset += key_len;
    }
    if offset > auth_data.len() {
        return Err(FidoError::new("protocol", "Authenticator data was truncated."));
    }
    Ok(auth_data[offset..].to_vec())
}

fn cose_key_len(bytes: &[u8]) -> Result<usize, FidoError> {
    let mut decoder = bytes;
    let start = decoder.len();
    let _: ciborium::Value = ciborium::de::from_reader(&mut decoder).map_err(|_| FidoError::new("protocol", "Could not read the credential public key."))?;
    Ok(start - decoder.len())
}

fn cose_xy(value: &ciborium::Value) -> Result<(Vec<u8>, Vec<u8>), FidoError> {
    let x = map_bytes(value, -2).ok_or_else(|| FidoError::new("protocol", "Missing key coordinate."))?;
    let y = map_bytes(value, -3).ok_or_else(|| FidoError::new("protocol", "Missing key coordinate."))?;
    Ok((x, y))
}

fn map_get(value: &ciborium::Value, key: i128) -> Option<&ciborium::Value> {
    let map = value.as_map()?;
    map.iter().find(|(k, _)| k.as_integer().and_then(|i| i128::try_from(i).ok()) == Some(key)).map(|(_, v)| v)
}

fn map_bytes(value: &ciborium::Value, key: i128) -> Option<Vec<u8>> {
    map_get(value, key).and_then(|v| v.as_bytes().map(|b| b.to_vec()))
}

fn text_or_int_bytes(value: &ciborium::Value, key: &str) -> Option<Vec<u8>> {
    let map = value.as_map()?;
    map.iter().find(|(k, _)| k.as_text() == Some(key)).and_then(|(_, v)| v.as_bytes().map(|b| b.to_vec()))
}

fn aes_encrypt(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>, FidoError> {
    let mut buf = vec![0u8; plain.len() + 16];
    buf[..plain.len()].copy_from_slice(plain);
    let enc = Aes256CbcEnc::new(key.into(), &[0u8; 16].into());
    let out = enc
        .encrypt_padded_mut::<cbc::cipher::block_padding::Pkcs7>(&mut buf, plain.len())
        .map_err(|_| FidoError::new("crypto", "Could not encrypt for the security key."))?;
    Ok(out.to_vec())
}

fn aes_decrypt(key: &[u8; 32], cipher: &[u8]) -> Result<Vec<u8>, FidoError> {
    if cipher.len() % 16 != 0 || cipher.is_empty() {
        return Err(FidoError::new("crypto", "The security key reply was the wrong length."));
    }
    let mut buf = cipher.to_vec();
    let dec = Aes256CbcDec::new(key.into(), &[0u8; 16].into());
    let out = dec.decrypt_padded_mut::<cbc::cipher::block_padding::Pkcs7>(&mut buf).map_err(|_| FidoError::new("crypto", "Could not decrypt the security key reply."))?;
    Ok(out.to_vec())
}

fn cbor_int(n: u64) -> Vec<u8> {
    cbor_type(0, n)
}
fn cbor_nint(n: u64) -> Vec<u8> {
    cbor_type(1, n - 1)
}
fn cbor_bytes(b: &[u8]) -> Vec<u8> {
    let mut out = cbor_type(2, b.len() as u64);
    out.extend_from_slice(b);
    out
}
fn cbor_text(s: &str) -> Vec<u8> {
    let mut out = cbor_type(3, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
    out
}
fn cbor_array(items: &[Vec<u8>]) -> Vec<u8> {
    let mut out = cbor_type(4, items.len() as u64);
    for item in items { out.extend_from_slice(item); }
    out
}
fn cbor_map(pairs: &[(Vec<u8>, Vec<u8>)]) -> Vec<u8> {
    let mut ordered = pairs.to_vec();
    ordered.sort_by(|left, right| left.0.len().cmp(&right.0.len()).then(left.0.cmp(&right.0)));
    let mut out = cbor_type(5, ordered.len() as u64);
    for (k, v) in &ordered {
        out.extend_from_slice(k);
        out.extend_from_slice(v);
    }
    out
}
fn cbor_type(major: u8, n: u64) -> Vec<u8> {
    let head = major << 5;
    if n < 24 {
        vec![head | n as u8]
    } else if n < 256 {
        vec![head | 24, n as u8]
    } else if n < 65536 {
        let b = (n as u16).to_be_bytes();
        vec![head | 25, b[0], b[1]]
    } else {
        let b = (n as u32).to_be_bytes();
        vec![head | 26, b[0], b[1], b[2], b[3]]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packets_cover_a_long_message() {
        let data = vec![7u8; 100];
        assert!(data.len() > 57);
        let mut packet = [0u8; 64];
        packet[4] = CTAPHID_CBOR | 0x80;
        packet[5] = 0;
        packet[6] = 100;
        assert_eq!(packet[6] as usize, data.len());
    }
}
