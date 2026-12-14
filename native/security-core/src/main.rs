use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, Verifier, VerifyingKey};
use std::env;

fn fail(code:&str)->!{ eprintln!("{code}"); std::process::exit(2); }
fn arg(name:&str)->String{ let args:Vec<String>=env::args().collect();let i=args.iter().position(|x|x==name).unwrap_or_else(||fail("ARG_MISSING"));args.get(i+1).cloned().unwrap_or_else(||fail("ARG_VALUE_MISSING")) }
fn main(){
    if env::args().nth(1).as_deref()!=Some("verify") { fail("COMMAND_INVALID"); }
    let public_pem=String::from_utf8(STANDARD.decode(arg("--public-key-pem-base64")).unwrap_or_else(|_|fail("PUBLIC_KEY_BASE64_INVALID"))).unwrap_or_else(|_|fail("PUBLIC_KEY_UTF8_INVALID"));
    let key=VerifyingKey::from_public_key_pem(&public_pem).unwrap_or_else(|_|fail("PUBLIC_KEY_INVALID"));
    let msg=STANDARD.decode(arg("--message-base64")).unwrap_or_else(|_|fail("MESSAGE_BASE64_INVALID"));
    let sig_bytes=STANDARD.decode(arg("--signature-base64")).unwrap_or_else(|_|fail("SIGNATURE_BASE64_INVALID"));
    let sig=Signature::from_slice(&sig_bytes).unwrap_or_else(|_|fail("SIGNATURE_INVALID"));
    if key.verify(&msg,&sig).is_err(){fail("SIGNATURE_VERIFY_FAILED");}
    println!("OK");
}
