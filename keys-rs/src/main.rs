mod crypto;
mod fido;
mod keystore;

use crypto::{open_tree, seal_tree};
use keystore::Dir;
use std::env;
use std::io::{self, Read};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    let mut args = env::args().skip(1);
    let cmd = args.next().unwrap_or_else(|| "help".into());
    let mut dir = PathBuf::from(".");
    let mut rest = Vec::new();
    let mut argv = args.peekable();
    while let Some(arg) = argv.next() {
        if arg == "--dir" {
            if let Some(value) = argv.next() {
                dir = PathBuf::from(value);
            }
        } else {
            rest.push(arg);
        }
    }
    let result = dispatch(&cmd, &dir, &rest);
    match result {
        Ok(value) => println!("{value}"),
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
}

fn dispatch(cmd: &str, dir: &PathBuf, rest: &[String]) -> Result<String, String> {
    let keys = Dir::new(dir.join("keys"));
    match cmd {
        "probe" => Ok(keys.probe().to_string()),
        "slots" => Ok(serde_json::to_string(&keys.public_slots()?).unwrap()),
        "enroll-passphrase" => {
            let body = read_stdin()?;
            let password = body["password"].as_str().unwrap_or("").to_string();
            keys.enroll_passphrase(&password)?;
            Ok(serde_json::to_string(&keys.public_slots()?).unwrap())
        }
        "phrase-pending" => {
            match keys.pending_phrase()? {
                Some((words, quiz)) => Ok(serde_json::json!({"pending": true, "words": words, "questions": quiz}).to_string()),
                None => Ok(serde_json::json!({"pending": false}).to_string()),
            }
        }
        "phrase-start" => {
            let words = keys.begin_phrase()?;
            let quiz = keys.quiz()?;
            Ok(serde_json::json!({"words": words, "questions": quiz, "warning": "If you lose this phrase and every security key, nobody can recover your books. MySecureERP cannot reset it."}).to_string())
        }
        "phrase-confirm" => {
            let body = read_stdin()?;
            let answers = body["answers"].as_object().cloned().unwrap_or_default();
            keys.confirm_phrase(&answers)?;
            Ok(serde_json::to_string(&keys.public_slots()?).unwrap())
        }
        "pdeathsig" => pdeathsig(rest),
        "fido-pending" => Ok(serde_json::json!({"pending": keys.fido_pending()}).to_string()),
        "fido-hold" => {
            let body = read_stdin()?;
            let pin = body["pin"].as_str().filter(|pin| !pin.is_empty());
            let label = rest.first().map(|s| s.as_str()).unwrap_or("Security key");
            keys.hold_fido(label, pin)?;
            Ok(serde_json::json!({"ok": true, "pending": true}).to_string())
        }
        "fido-hold-soft" => {
            if env::var("MYSECUREERP_SOFT_FIDO").ok().as_deref() != Some("1") {
                return Err("No security key is plugged in. A software key is only used when MYSECUREERP_SOFT_FIDO=1.".into());
            }
            let label = rest.first().map(|s| s.as_str()).unwrap_or("Security key");
            keys.hold_soft_fido(label)?;
            Ok(serde_json::json!({"ok": true, "pending": true, "simulated": true}).to_string())
        }
        "fido-commit" => {
            let body = read_stdin()?;
            let password = body["password"].as_str().filter(|password| !password.is_empty());
            keys.commit_fido(password)?;
            Ok(serde_json::json!({"ok": true, "needsPassword": password.is_some(), "slots": keys.public_slots()?}).to_string())
        }
        "enroll-fido" => {
            let body = read_stdin()?;
            let pin = body["pin"].as_str().filter(|pin| !pin.is_empty());
            let password = body["password"].as_str().filter(|password| !password.is_empty());
            let label = rest.first().map(|s| s.as_str()).unwrap_or("Security key");
            keys.enroll_fido(label, pin, password)?;
            Ok(serde_json::json!({"ok": true, "simulated": false, "slots": keys.public_slots()?}).to_string())
        }
        "enroll-soft-fido" => {
            let body = read_stdin()?;
            let label = rest.first().map(|s| s.as_str()).unwrap_or("Software security key");
            let password = body["password"].as_str().filter(|password| !password.is_empty());
            if env::var("MYSECUREERP_SOFT_FIDO").ok().as_deref() != Some("1") {
                return Err("No security key is plugged in. A software key is only used when MYSECUREERP_SOFT_FIDO=1.".into());
            }
            keys.enroll_soft_fido(label, password)?;
            Ok(serde_json::json!({"ok": true, "simulated": true, "slots": keys.public_slots()?}).to_string())
        }
        "remove-slot" => {
            let id = rest.first().cloned().ok_or("Missing slot id")?;
            let rotate = rest.iter().any(|arg| arg == "--rotate");
            Ok(keys.remove_slot(&id, rotate)?.to_string())
        }
        "seal" => {
            let pin = env::var("MYSECUREERP_FIDO_PIN").ok().filter(|value| !value.is_empty());
            let password = env::var("MYSECUREERP_SLOT_PASSWORD").ok().filter(|value| !value.is_empty());
            let dek = keys.unlock_any(pin.as_deref(), password.as_deref())?;
            let target = rest.first().map(PathBuf::from).unwrap_or_else(|| dir.join("backups"));
            let count = seal_tree(&dek, &target)?;
            Ok(serde_json::json!({"sealed": count, "path": target}).to_string())
        }
        "prove-unlock" => {
            let body = read_stdin()?;
            match body["method"].as_str().unwrap_or("") {
                "passphrase" => keys.prove_passphrase(body["password"].as_str().unwrap_or(""))?,
                "phrase" => keys.prove_phrase(body["phrase"].as_str().unwrap_or(""))?,
                "fido" => {
                    let pin = body["pin"].as_str().filter(|pin| !pin.is_empty());
                    let password = body["password"].as_str().filter(|password| !password.is_empty());
                    keys.prove_fido(pin, password)?;
                }
                _ => return Err("Choose a password, a security key, or the recovery phrase.".into()),
            }
            Ok(serde_json::json!({"ok": true}).to_string())
        }
        "open" => {
            let pin = env::var("MYSECUREERP_FIDO_PIN").ok().filter(|value| !value.is_empty());
            let password = env::var("MYSECUREERP_SLOT_PASSWORD").ok().filter(|value| !value.is_empty());
            let dek = keys.unlock_any(pin.as_deref(), password.as_deref())?;
            let target = rest.first().map(PathBuf::from).unwrap_or_else(|| dir.join("backups"));
            let count = open_tree(&dek, &target)?;
            Ok(serde_json::json!({"opened": count, "path": target}).to_string())
        }
        "help" => Ok("mysecureerp-keys probe|slots|enroll-passphrase|phrase-start|phrase-confirm|enroll-soft-fido|remove-slot|prove-unlock|seal|open".into()),
        other => Err(format!("Unknown command {other}")),
    }
}

fn pdeathsig(rest: &[String]) -> Result<String, String> {
    let Some(program) = rest.first() else {
        return Err("pdeathsig needs a program to run".into());
    };
    unsafe {
        libc::prctl(1, libc::SIGTERM, 0, 0, 0);
        if libc::getppid() == 1 {
            std::process::exit(1);
        }
    }
    let error = Command::new(program).args(&rest[1..]).exec();
    Err(format!("Could not start {program}: {error}"))
}

fn read_stdin() -> Result<serde_json::Value, String> {
    let mut buf = String::new();
    io::stdin().read_to_string(&mut buf).map_err(|err| err.to_string())?;
    if buf.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }
    serde_json::from_str(&buf).map_err(|err| err.to_string())
}
