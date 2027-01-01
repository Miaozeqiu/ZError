//! Literal masking for one immutable vault snapshot. Match IDs point into the
//! snapshot, never into a generated regular expression or a long-lived cache.
use super::{reference_at_start, token, Vault, SECRET_PREFIX};
use aho_corasick::{AhoCorasick, MatchKind};
use serde_json::Value;
use std::collections::BTreeMap;

const UNBOUND: &str = "[已隐藏的网站凭据，请在目标网站的安全登录表单中重新填写]";
const UNSAVED: &str = "[凭据未保存，原文已隐藏]";

struct Literal<'a> {
    value: &'a str,
    replacement: String,
}

pub(super) struct Redactor<'a> {
    vault: &'a Vault,
    literals: Vec<Literal<'a>>,
    matcher: Option<AhoCorasick>,
    pub(super) unbound_site_credentials: bool,
}

fn identifier_byte(byte: &u8) -> bool {
    byte.is_ascii_alphanumeric() || *byte == b'_'
}

impl<'a> Redactor<'a> {
    pub(super) fn new(vault: &'a Vault) -> Self {
        let mut values = BTreeMap::<&str, String>::new();
        // The same value may occur in unrelated accounts or in a retired
        // password. It must not select an arbitrary site by sorting order.
        let mut add = |value: &'a str, replacement: String| {
            if value.is_empty() {
                return;
            }
            let previous = values.entry(value).or_insert_with(|| replacement.clone());
            if *previous != replacement
                && (previous.starts_with("{{secret:site/")
                    || replacement.starts_with("{{secret:site/"))
            {
                *previous = UNBOUND.to_owned();
            }
        };
        for (id, entry) in &vault.secrets {
            add(&entry.value, token(id));
        }
        for (value, replacement) in &vault.retired {
            add(value, replacement.clone());
        }
        let literals: Vec<_> = values
            .into_iter()
            .map(|(value, replacement)| Literal { value, replacement })
            .collect();
        let matcher = if literals.is_empty() {
            None
        } else {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .build(literals.iter().map(|item| item.value))
                .ok()
        };
        Self {
            vault,
            literals,
            matcher,
            unbound_site_credentials: false,
        }
    }

    fn find(&self, input: &str) -> Option<(usize, &Literal<'a>)> {
        if let Some(matcher) = &self.matcher {
            let m = matcher.find(input)?;
            return Some((m.start(), &self.literals[m.pattern().as_usize()]));
        }
        // If the dictionary exceeds the matcher's size limit, preserve the
        // same semantics without a panic or returning unmasked text.
        self.literals
            .iter()
            .filter_map(|item| input.find(item.value).map(|at| (at, item)))
            .min_by_key(|(at, item)| (*at, std::cmp::Reverse(item.value.len())))
    }

    pub(super) fn text(&self, text: &str) -> String {
        // Compare complete spans in the original input. A handle is opaque,
        // except when a longer registered literal includes it (e.g. a password
        // containing braces). Never rescan replacement text as a credential.
        let mut markers = text
            .match_indices(['{', '['])
            .filter_map(|(at, _)| {
                let rest = &text[at..];
                let marker = reference_at_start(rest)
                    .or_else(|| rest.starts_with(UNBOUND).then_some(UNBOUND))
                    .or_else(|| rest.starts_with(UNSAVED).then_some(UNSAVED))?;
                Some((at, marker))
            })
            .peekable();
        let mut out = String::with_capacity(text.len());
        let mut start = 0;
        loop {
            let next = self
                .find(&text[start..])
                .map(|(pos, item)| (start + pos, item));
            while let Some((at, marker)) = markers.next_if(|&(at, marker)| {
                next.is_none_or(|(pos, item)| {
                    at < pos || (at == pos && marker.len() >= item.value.len())
                })
            }) {
                if at < start {
                    continue;
                }
                out.push_str(&text[start..at]);
                out.push_str(
                    self.vault
                        .aliases
                        .get(marker)
                        .map(String::as_str)
                        .unwrap_or(marker),
                );
                start = at + marker.len();
            }
            let Some((at, item)) = next else { break };
            if at < start {
                continue;
            }
            out.push_str(&text[start..at]);
            start = at + item.value.len();
            if item.value.len() <= 3
                && item.value.as_bytes().iter().all(identifier_byte)
                && (text.as_bytes()[..at].last().is_some_and(identifier_byte)
                    || text.as_bytes().get(start).is_some_and(identifier_byte))
            {
                out.push_str(item.value);
            } else if self.unbound_site_credentials
                && item.replacement.starts_with("{{secret:site/")
            {
                out.push_str(UNBOUND);
            } else {
                out.push_str(&item.replacement);
            }
        }
        out.push_str(&text[start..]);
        out
    }

    pub(super) fn value(&self, data: &mut Value) {
        match data {
            Value::String(s) => {
                if matches!(s.trim_start().as_bytes().first(), Some(b'{' | b'[')) {
                    if self
                        .find(s)
                        .is_some_and(|(at, item)| at == 0 && item.value == s.as_str())
                    {
                        *s = self.text(s);
                        return;
                    }
                    if let Ok(mut nested) = serde_json::from_str::<Value>(s) {
                        self.value(&mut nested);
                        *s = nested.to_string();
                        return;
                    }
                }
                if (!self.vault.aliases.is_empty() && s.contains(SECRET_PREFIX))
                    || self.find(s).is_some()
                {
                    *s = self.text(s);
                }
            }
            Value::Array(rows) => rows.iter_mut().for_each(|row| self.value(row)),
            Value::Object(rows) => {
                let tool = rows.contains_key("arguments")
                    || rows.contains_key("tool_call_id")
                    || rows.get("kind").and_then(Value::as_str) == Some("tool");
                for (key, row) in rows.iter_mut() {
                    if !matches!(
                        key.as_str(),
                        "id" | "role" | "tool_call_id" | "source_message_id"
                    ) && !(key == "name" && tool)
                    {
                        self.value(row);
                    }
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret_vault::put_secret;

    #[test]
    fn shared_literal_cases_and_fallback() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../testdata/security/secret-literals.json"
        ))
        .unwrap();
        let mut vault = Vault::default();
        for (id, value) in fixture["values"].as_object().unwrap() {
            let kind = if id.starts_with("site/") {
                "site"
            } else {
                "api"
            };
            put_secret(&mut vault, id, value.as_str().unwrap(), kind, vec![]).unwrap();
        }
        let mut redactor = Redactor::new(&vault);
        assert!(redactor.matcher.is_some());
        for _ in 0..2 {
            for case in fixture["cases"].as_array().unwrap() {
                redactor.unbound_site_credentials = case[2].as_bool().unwrap_or(false);
                let mut actual = case[0].clone();
                redactor.value(&mut actual);
                assert_eq!(actual, case[1]);
                redactor.value(&mut actual);
                assert_eq!(actual, case[1]);
            }
            redactor.matcher = None;
        }
    }

    #[test]
    fn alias_in_an_object_is_migrated_even_without_a_plaintext_match() {
        let mut vault = Vault::default();
        let old = token("site/pending-x/password");
        let new = token("site/demo.example/password");
        vault.aliases.insert(old.clone(), new.clone());
        let mut data = serde_json::json!({ "content": old });
        Redactor::new(&vault).value(&mut data);
        assert_eq!(data["content"], new);
    }
}
