//! Narrow native security core scaffold.
//! Phase 1 establishes the boundary. Production FFI/Node binding is a later hardening task.
use ed25519_dalek::{Signature, Verifier, VerifyingKey};

pub fn verify_ed25519(message: &[u8], signature: &[u8; 64], public_key: &[u8; 32]) -> bool {
    let Ok(key) = VerifyingKey::from_bytes(public_key) else { return false; };
    let sig = Signature::from_bytes(signature);
    key.verify(message, &sig).is_ok()
}

#[cfg(test)]
mod tests {
    #[test]
    fn rejects_invalid_material() {
        assert!(!super::verify_ed25519(b"message", &[0u8; 64], &[0u8; 32]));
    }
}
