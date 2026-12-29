//! Separate CLI, vault, database and WebView2 data for local multi-account tests.
//! Compiled only into Windows debug binaries. Never fall back to the user's
//! normal profile when an explicit profile name is invalid.
use std::path::PathBuf;

fn valid_name(name: &str) -> bool {
    (1..=40).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(crate) fn root() -> Option<PathBuf> {
    let value = std::env::var_os("ZERROR_DEV_PROFILE")?;
    let name = value.to_str().filter(|v| valid_name(v)).expect("Invalid ZERROR_DEV_PROFILE");
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").expect("Missing LOCALAPPDATA"));
    assert!(local.is_absolute(), "Invalid LOCALAPPDATA");
    Some(local.join("ZError").join("dev-profiles").join(format!("profile-{name}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_are_single_unambiguous_path_components() {
        for name in ["teacher-1", "student", "a", "123"] {
            assert!(valid_name(name));
        }
        for name in ["", "Teacher", ".", "..", "../student", "a\\b", "c:drive", "x ", &"a".repeat(41)] {
            assert!(!valid_name(name));
        }
    }
}
