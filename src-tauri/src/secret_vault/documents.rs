//! Reuse the encoded contents of unchanged documents between checkpoints.
//! The persisted representation is still ordinary JSON.
use serde::{ser::SerializeMap, Deserialize, Serialize, Serializer};
use serde_json::{value::RawValue, Value};
use std::{
    collections::BTreeMap,
    ops::{Deref, DerefMut},
    sync::{Arc, OnceLock},
};

const REGISTRY: &str = "website_repositories";
const CHATS: &str = "agent_chats";

#[derive(Clone, Default, Deserialize)]
#[serde(transparent)]
pub(super) struct Documents {
    values: BTreeMap<String, Value>,
    #[serde(skip)]
    registry: OnceLock<Arc<RawValue>>,
    #[serde(skip)]
    chats: Vec<Arc<RawValue>>,
}

impl Documents {
    pub(super) fn without(&self, name: &str) -> Self {
        Self {
            values: self
                .values
                .iter()
                .filter(|(key, _)| key.as_str() != name)
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
            registry: if name == REGISTRY {
                OnceLock::new()
            } else {
                self.registry.clone()
            },
            chats: if name == CHATS {
                Vec::new()
            } else {
                self.chats.clone()
            },
        }
    }

    pub(super) fn insert(&mut self, key: String, value: Value) -> Option<Value> {
        if key == REGISTRY {
            self.registry.take();
        } else if key == CHATS {
            self.chats.clear();
        }
        self.values.insert(key, value)
    }

    // The indices come from the validated delta, in the order of the final
    // document. Never accept serialized chat JSON from the caller.
    pub(super) fn insert_chats(
        &mut self,
        value: Value,
        previous: &Self,
        sources: &[Option<usize>],
    ) -> Result<(), String> {
        let sessions = value.as_array().ok_or("聊天记录格式无效")?;
        let mut encoded = Vec::with_capacity(sessions.len());
        for (position, session) in sessions.iter().enumerate() {
            if let Some(&Some(index)) = sources.get(position) {
                if let Some(row) = previous.chats.get(index) {
                    encoded.push(Arc::clone(row));
                    continue;
                }
            }
            let row = serde_json::value::to_raw_value(session).map_err(|_| "会话序列化失败")?;
            encoded.push(Arc::from(row));
        }
        self.chats = encoded;
        self.values.insert(CHATS.into(), value);
        Ok(())
    }
}

impl Deref for Documents {
    type Target = BTreeMap<String, Value>;

    fn deref(&self) -> &Self::Target {
        &self.values
    }
}

impl DerefMut for Documents {
    fn deref_mut(&mut self) -> &mut Self::Target {
        // A migration or in-place edit may touch any cached field.
        self.registry.take();
        self.chats.clear();
        &mut self.values
    }
}

impl Serialize for Documents {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.values.len()))?;
        for (name, value) in &self.values {
            if name == REGISTRY {
                // Only serde_json's own output is eligible for raw serialization.
                let encoded = match self.registry.get() {
                    Some(data) => data,
                    None => {
                        let data = serde_json::value::to_raw_value(value)
                            .map_err(serde::ser::Error::custom)?;
                        self.registry.get_or_init(|| Arc::from(data))
                    }
                };
                map.serialize_entry(name, encoded.as_ref())?;
            } else if name == CHATS && !self.chats.is_empty() {
                let rows: Vec<&RawValue> = self.chats.iter().map(Arc::as_ref).collect();
                map.serialize_entry(name, &rows)?;
            } else {
                map.serialize_entry(name, value)?;
            }
        }
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chat_bytes_follow_the_committed_sessions_only() {
        let assert_consistent = |docs: &Documents| {
            let bytes = serde_json::to_vec(docs).unwrap();
            assert_eq!(bytes, serde_json::to_vec(&docs.values).unwrap());
            let restored: Documents = serde_json::from_slice(&bytes).unwrap();
            assert!(restored.chats.is_empty());
            assert_eq!(restored.values, docs.values);
        };
        let mut docs = Documents::default();
        let first = json!([{"id":"a","text":"旧内容"}, {"id":"b","text":"引号 \"、换行\n"}]);
        docs.insert_chats(first, &Documents::default(), &[]).unwrap();
        assert_consistent(&docs);
        let mut changed = docs.without(CHATS);
        assert!(changed.chats.is_empty());
        let rows = json!([docs[CHATS][1], {"id":"a","text":"新内容"}]);
        changed.insert_chats(rows, &docs, &[Some(1), None]).unwrap();
        assert!(Arc::ptr_eq(&docs.chats[1], &changed.chats[0]));
        assert!(!Arc::ptr_eq(&docs.chats[0], &changed.chats[1]));
        assert_consistent(&changed);

        let mut other = changed.without("website_workflows");
        other.insert("website_workflows".into(), json!([]));
        assert!(Arc::ptr_eq(&changed.chats[0], &other.chats[0]));
        assert_consistent(&other);
        other.get_mut(CHATS).unwrap()[0]["text"] = json!("已重新脱敏");
        assert!(other.chats.is_empty());
        assert_consistent(&other);
        changed.insert(CHATS.into(), json!([]));
        assert!(changed.chats.is_empty());
        assert_consistent(&changed);
        assert_consistent(&docs);
    }

    #[test]
    fn registry_bytes_are_shared_only_by_snapshots_with_unchanged_packages() {
        let original = json!({
            "website_repositories": {"entries":{"example":{"script":"const label = \"课程\";\n"}}},
            "agent_chats": [{"id":"a"}],
        });
        let docs: Documents = serde_json::from_value(original.clone()).unwrap();
        let encoded = serde_json::to_vec(&docs).unwrap();
        assert_eq!(encoded, serde_json::to_vec(&original).unwrap());
        let mut updated = docs.without("agent_chats");
        updated.insert("agent_chats".into(), json!([{"id":"b"}]));
        assert!(Arc::ptr_eq(
            docs.registry.get().unwrap(),
            updated.registry.get().unwrap()
        ));
        let result: Value = serde_json::from_slice(&serde_json::to_vec(&updated).unwrap()).unwrap();
        assert_eq!(result[REGISTRY], original[REGISTRY]);
        assert_eq!(result["agent_chats"][0]["id"], "b");

        // A discarded write cannot invalidate or mutate the committed snapshot.
        updated.get_mut(REGISTRY).unwrap()["entries"] = json!({});
        assert!(updated.registry.get().is_none());
        assert_eq!(
            serde_json::to_value(&updated).unwrap()[REGISTRY]["entries"],
            json!({})
        );
        assert_eq!(serde_json::to_vec(&docs).unwrap(), encoded);
        updated.insert(REGISTRY.into(), json!({"version":3}));
        assert_eq!(
            serde_json::to_value(&updated).unwrap()[REGISTRY],
            json!({"version":3})
        );
        let mut removed = updated.without(REGISTRY);
        assert!(removed.registry.get().is_none());
        assert!(serde_json::to_value(&removed)
            .unwrap()
            .get(REGISTRY)
            .is_none());
        removed.insert(REGISTRY.into(), json!({"version":4}));
        assert_eq!(
            serde_json::to_value(removed).unwrap()[REGISTRY],
            json!({"version":4})
        );
    }
}
