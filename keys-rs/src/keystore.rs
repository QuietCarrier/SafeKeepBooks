//! Key slots. Any one slot unwraps the same data key.
//! A slot that may have been used is not trusted after removal: rotate makes a new data key.

use crate::crypto::{self, Wrap};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone)]
pub struct Slot {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub created: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kdf: Option<Kdf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub salt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soft: Option<bool>,
    pub wrap: Wrap,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Kdf {
    pub salt: String,
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Store {
    pub version: u32,
    pub slots: Vec<Slot>,
}

pub struct Dir {
    pub root: PathBuf,
}

impl Dir {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn ensure(&self) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|err| err.to_string())
    }

    fn store_path(&self) -> PathBuf {
        self.root.join("keystore.json")
    }
    fn device_path(&self) -> PathBuf {
        self.root.join("device.key")
    }
    fn phrase_path(&self) -> PathBuf {
        self.root.join("pending-phrase")
    }
    fn quiz_path(&self) -> PathBuf {
        self.root.join("pending-quiz")
    }
    fn soft_path(&self) -> PathBuf {
        self.root.join("soft-fido.json")
    }
    fn dek_cache(&self) -> PathBuf {
        self.root.join("dek.open")
    }

    pub fn load(&self) -> Result<Store, String> {
        let path = self.store_path();
        if !path.exists() {
            return Ok(Store { version: 2, slots: Vec::new() });
        }
        let text = fs::read_to_string(&path).map_err(|err| err.to_string())?;
        let value: serde_json::Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(_) => return Ok(Store { version: 2, slots: Vec::new() }),
        };
        if value.get("version").and_then(|item| item.as_u64()) != Some(2) {
            return Ok(Store { version: 2, slots: Vec::new() });
        }
        serde_json::from_value(value).map_err(|err| err.to_string())
    }

    pub fn save(&self, store: &Store) -> Result<(), String> {
        self.ensure()?;
        let text = serde_json::to_string_pretty(store).map_err(|err| err.to_string())? + "\n";
        atomic_secret(&self.store_path(), text.as_bytes())
    }

    pub fn device_key(&self) -> Result<[u8; 32], String> {
        let bytes = fs::read(self.device_path()).map_err(|err| err.to_string())?;
        bytes.try_into().map_err(|_| "device.key is not 32 bytes".to_string())
    }

    pub fn ensure_device(&self) -> Result<[u8; 32], String> {
        self.ensure()?;
        if self.device_path().exists() {
            return self.device_key();
        }
        let key = crypto::generate_dek();
        atomic_secret(&self.device_path(), &key)?;
        Ok(key)
    }

    pub fn ensure_dek(&self) -> Result<Vec<u8>, String> {
        if let Ok(dek) = self.unlock_device() {
            return Ok(dek);
        }
        let dek = crypto::generate_dek().to_vec();
        let device = self.ensure_device()?;
        let wrap = crypto::wrap_key(&dek, &device)?;
        let mut store = self.load()?;
        if !store.slots.iter().any(|slot| slot.kind == "device") {
            store.slots.push(Slot {
                id: new_id(),
                kind: "device".into(),
                name: "This computer".into(),
                created: now(),
                kdf: None,
                salt: None,
                credential_id: None,
                soft: None,
                wrap,
            });
            self.save(&store)?;
        }
        let _ = fs::remove_file(self.dek_cache());
        Ok(dek)
    }

    pub fn unlock_any(&self, pin: Option<&str>) -> Result<Vec<u8>, String> {
        if let Ok(dek) = self.unlock_device() {
            return Ok(dek);
        }
        let store = self.load()?;
        let mut last = "This computer has no saved unlock. Plug in a security key that was enrolled here.".to_string();
        for slot in store.slots.iter().filter(|slot| slot.kind == "fido" && !slot.soft.unwrap_or(false)) {
            let cred = hex::decode(slot.credential_id.clone().unwrap_or_default()).unwrap_or_default();
            let salt = hex::decode(slot.salt.clone().unwrap_or_default()).unwrap_or_default();
            if cred.is_empty() || salt.is_empty() {
                continue;
            }
            match crate::fido::hmac_for(&cred, &salt, pin) {
                Ok(output) => match crypto::unwrap_key(&slot.wrap, &output) {
                    Ok(dek) => return Ok(dek),
                    Err(err) => last = err,
                },
                Err(err) => last = err.to_string(),
            }
        }
        Err(last)
    }

    pub fn unlock_device(&self) -> Result<Vec<u8>, String> {
        let store = self.load()?;
        let slot = store
            .slots
            .iter()
            .find(|slot| slot.kind == "device")
            .ok_or("This computer has no saved unlock")?;
        let device = self.device_key()?;
        crypto::unwrap_key(&slot.wrap, &device)
    }

    pub fn unlock_passphrase(&self, password: &str) -> Result<Vec<u8>, String> {
        let store = self.load()?;
        let slot = store
            .slots
            .iter()
            .find(|slot| slot.kind == "passphrase")
            .ok_or("No password is set")?;
        let kdf = slot.kdf.as_ref().ok_or("Password slot has no KDF")?;
        let salt = hex::decode(&kdf.salt).map_err(|err| err.to_string())?;
        let kek = crypto::argon2id(password, &salt)?;
        crypto::unwrap_key(&slot.wrap, &kek)
    }

    pub fn enroll_passphrase(&self, password: &str) -> Result<Slot, String> {
        if password.len() < 8 {
            return Err("Use at least 8 characters. This locks the books. It is not your computer password.".into());
        }
        let dek = self.ensure_dek()?;
        let salt = crypto::random_bytes(16);
        let kek = crypto::argon2id(password, &salt)?;
        let wrap = crypto::wrap_key(&dek, &kek)?;
        let slot = Slot {
            id: new_id(),
            kind: "passphrase".into(),
            name: "Password".into(),
            created: now(),
            kdf: Some(Kdf { salt: hex::encode(salt), m_kib: 65536, t: 3, p: 4 }),
            salt: None,
            credential_id: None,
            soft: None,
            wrap,
        };
        let mut store = self.load()?;
        store.slots.retain(|existing| existing.kind != "passphrase");
        store.slots.push(slot.clone());
        self.save(&store)?;
        Ok(slot)
    }

    pub fn begin_phrase(&self) -> Result<Vec<String>, String> {
        self.ensure()?;
        let phrase = crypto::generate_phrase();
        atomic_secret(&self.phrase_path(), phrase.as_bytes())?;
        let words: Vec<String> = phrase.split_whitespace().map(|w| w.to_string()).collect();
        let mut indexes: Vec<usize> = (0..words.len()).collect();
        for i in (1..indexes.len()).rev() {
            let j = (crypto::random_bytes(1)[0] as usize) % (i + 1);
            indexes.swap(i, j);
        }
        let quiz: Vec<serde_json::Value> = indexes.into_iter().take(3).map(|index| {
            serde_json::json!({"index": index, "position": index + 1})
        }).collect();
        atomic_secret(&self.quiz_path(), serde_json::to_string(&quiz).unwrap().as_bytes())?;
        Ok(words)
    }

    pub fn quiz(&self) -> Result<Vec<serde_json::Value>, String> {
        let text = fs::read_to_string(self.quiz_path()).map_err(|_| "Start the recovery phrase first".to_string())?;
        serde_json::from_str(&text).map_err(|err| err.to_string())
    }

    pub fn confirm_phrase(&self, answers: &serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
        let phrase = fs::read_to_string(self.phrase_path()).map_err(|_| "Start the recovery phrase first".to_string())?;
        let words: Vec<&str> = phrase.split_whitespace().collect();
        let quiz: Vec<serde_json::Value> = serde_json::from_str(
            &fs::read_to_string(self.quiz_path()).map_err(|_| "Start the recovery phrase first".to_string())?,
        ).map_err(|err| err.to_string())?;
        for item in &quiz {
            let index = item["index"].as_u64().ok_or("Bad quiz")? as usize;
            let given = answers
                .get(&index.to_string())
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            if given != words[index] {
                return Err(format!("Word {} does not match. Check the phrase you wrote down.", index + 1));
            }
        }
        let dek = self.ensure_dek()?;
        let kek = crypto::phrase_kek(&phrase)?;
        let wrap = crypto::wrap_key(&dek, &kek)?;
        let slot = Slot {
            id: new_id(),
            kind: "phrase".into(),
            name: "Recovery phrase".into(),
            created: now(),
            kdf: None,
            salt: None,
            credential_id: None,
            soft: None,
            wrap,
        };
        let mut store = self.load()?;
        store.slots.retain(|existing| existing.kind != "phrase");
        store.slots.push(slot);
        self.save(&store)?;
        shred(&self.phrase_path())?;
        shred(&self.quiz_path())?;
        Ok(())
    }

    pub fn enroll_soft_fido(&self, label: &str) -> Result<Slot, String> {
        self.ensure()?;
        let dek = self.ensure_dek()?;
        let credential = crypto::random_bytes(16);
        let secret = crypto::random_bytes(32);
        let salt = crypto::random_bytes(32);
        let mac = crypto::hmac_sha256(&secret, &salt);
        let wrap = crypto::wrap_key(&dek, &mac)?;
        let record = serde_json::json!({
            "credentialId": hex::encode(&credential),
            "secret": hex::encode(&secret),
        });
        let mut all = if self.soft_path().exists() {
            serde_json::from_str::<Vec<serde_json::Value>>(&fs::read_to_string(self.soft_path()).unwrap_or_else(|_| "[]".into())).unwrap_or_default()
        } else {
            Vec::new()
        };
        all.push(record);
        atomic_secret(&self.soft_path(), serde_json::to_string_pretty(&all).unwrap().as_bytes())?;
        let slot = Slot {
            id: new_id(),
            kind: "fido".into(),
            name: if label.is_empty() { "Software security key".into() } else { label.into() },
            created: now(),
            kdf: None,
            salt: Some(hex::encode(salt)),
            credential_id: Some(hex::encode(credential)),
            soft: Some(true),
            wrap,
        };
        let mut store = self.load()?;
        store.slots.push(slot.clone());
        self.save(&store)?;
        Ok(slot)
    }

    pub fn probe(&self) -> serde_json::Value {
        let soft = std::env::var("MYSECUREERP_SOFT_FIDO").ok().as_deref() == Some("1");
        let hardware = crate::fido::probe().unwrap_or_else(|err| serde_json::json!({
            "hardware": 0,
            "message": err.message,
            "accessDenied": err.code == "access-denied",
        }));
        let mut value = hardware;
        if let Some(obj) = value.as_object_mut() {
            obj.insert("softAvailable".into(), serde_json::json!(soft));
            obj.insert("simulated".into(), serde_json::json!(soft && obj.get("hardware").and_then(|n| n.as_u64()).unwrap_or(0) == 0));
        }
        value
    }

    pub fn enroll_fido(&self, label: &str, pin: Option<&str>) -> Result<(), String> {
        let enrolled = crate::fido::enroll(label, pin).map_err(|err| format!("{}: {}", err.code, err.message))?;
        let dek = self.ensure_dek()?;
        let wrap = crypto::wrap_key(&dek, &enrolled.output)?;
        let slot = Slot {
            id: new_id(),
            kind: "fido".into(),
            name: if label.is_empty() { "Security key".into() } else { label.into() },
            created: now(),
            kdf: None,
            salt: Some(hex::encode(enrolled.salt)),
            credential_id: Some(hex::encode(enrolled.credential_id)),
            soft: Some(false),
            wrap,
        };
        let mut store = self.load()?;
        store.slots.push(slot);
        self.save(&store)?;
        Ok(())
    }

    pub fn public_slots(&self) -> Result<Vec<serde_json::Value>, String> {
        let store = self.load()?;
        Ok(store.slots.iter().map(|slot| {
            serde_json::json!({
                "id": slot.id,
                "type": slot.kind,
                "name": slot.name,
                "created": slot.created,
                "soft": slot.soft.unwrap_or(false),
            })
        }).collect())
    }

    pub fn remove_slot(&self, id: &str, rotate: bool) -> Result<serde_json::Value, String> {
        let mut store = self.load()?;
        if store.slots.len() <= 1 {
            return Err("The last way to open your books cannot be removed. Add another one first.".into());
        }
        let Some(pos) = store.slots.iter().position(|slot| slot.id == id) else {
            return Err("That security method is not on this computer".into());
        };
        if store.slots[pos].kind == "device" && store.slots.iter().filter(|slot| slot.kind != "device").count() == 0 {
            return Err("Add a password, security key, or recovery phrase before removing this computer's unlock.".into());
        }
        store.slots.remove(pos);
        let mut rotated = false;
        let mut recreate = Vec::new();
        if rotate {
            let _old = self.unlock_device()?;
            let new_dek = crypto::generate_dek().to_vec();
            let mut kept = Vec::new();
            for slot in store.slots.drain(..) {
                match self.rewrapped(slot, &new_dek) {
                    Ok(updated) => kept.push(updated),
                    Err(kind) => recreate.push(kind),
                }
            }
            store.slots = kept;
            let _ = fs::remove_file(self.dek_cache());
            rotated = true;
        }
        self.save(&store)?;
        Ok(serde_json::json!({"removed": id, "rotated": rotated, "recreate": recreate}))
    }

    fn rewrapped(&self, mut slot: Slot, new_dek: &[u8]) -> Result<Slot, String> {
        let kek = match slot.kind.as_str() {
            "device" => self.device_key()?.to_vec(),
            "fido" if slot.soft.unwrap_or(false) => self.soft_kek(&slot)?,
            other => return Err(other.to_string()),
        };
        slot.wrap = crypto::wrap_key(new_dek, &kek)?;
        Ok(slot)
    }

    fn soft_kek(&self, slot: &Slot) -> Result<Vec<u8>, String> {
        let cred = slot.credential_id.clone().unwrap_or_default();
        let salt = hex::decode(slot.salt.clone().unwrap_or_default()).map_err(|err| err.to_string())?;
        let all: Vec<serde_json::Value> = serde_json::from_str(&fs::read_to_string(self.soft_path()).map_err(|err| err.to_string())?).map_err(|err| err.to_string())?;
        let secret_hex = all.iter().find_map(|row| {
            if row["credentialId"].as_str() == Some(cred.as_str()) {
                row["secret"].as_str().map(|s| s.to_string())
            } else {
                None
            }
        }).ok_or("Software security key record is missing")?;
        let secret = hex::decode(secret_hex).map_err(|err| err.to_string())?;
        Ok(crypto::hmac_sha256(&secret, &salt))
    }

}

fn new_id() -> String {
    hex::encode(crypto::random_bytes(8))
}

fn now() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("{secs}")
}

fn mode_600() -> fs::Permissions {
    use std::os::unix::fs::PermissionsExt;
    fs::Permissions::from_mode(0o600)
}

fn atomic_secret(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    {
        let mut file = OpenOptions::new().create(true).write(true).truncate(true).open(&tmp).map_err(|err| err.to_string())?;
        file.write_all(bytes).map_err(|err| err.to_string())?;
    }
    let _ = fs::set_permissions(&tmp, mode_600());
    fs::rename(&tmp, path).map_err(|err| err.to_string())?;
    let _ = fs::set_permissions(path, mode_600());
    Ok(())
}

fn shred(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let len = fs::metadata(path).map(|m| m.len() as usize).unwrap_or(0);
    atomic_secret(path, &vec![0u8; len])?;
    fs::remove_file(path).map_err(|err| err.to_string())
}
