//! Store the registry as ordinary JSON on disk. It contains the compiled
//! website packages, which rarely change between browser checkpoints.
use serde::{ser::SerializeMap, Deserialize, Serialize, Serializer};
use serde_json::{value::RawValue, Value};
use std::{
    collections::BTreeMap,
    ops::{Deref, DerefMut},
    sync::{Arc, OnceLock},
};

const REGISTRY: &str = "website_repositories";

#[derive(Clone, Default, Deserialize)]
#[serde(transparent)]
pub(super) struct Documents {
    values: BTreeMap<String, Value>,
    #[serde(skip)]
    registry: OnceLock<Arc<RawValue>>,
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
        }
    }

    pub(super) fn insert(&mut self, key: String, value: Value) -> Option<Value> {
        if key == REGISTRY {
            self.registry.take();
        }
        self.values.insert(key, value)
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
        // A migration or in-place edit may touch any field in the registry.
        self.registry.take();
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
