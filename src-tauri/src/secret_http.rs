//! API references are resolved only in native request headers, for their bound origin.
//! Redirects are disabled and reflected keys are filtered before returning response bytes.
use crate::secret_vault::{reference_at_start, SECRET_PREFIX};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{Mutex, OnceLock},
};
use tauri::ipc::Channel;
use zeroize::Zeroizing;

#[derive(Default)]
struct Requests {
    running: BTreeMap<String, tokio::task::AbortHandle>,
    // Cancellation can arrive while the request command is still being dispatched.
    cancelled: Vec<String>,
}
static REQUESTS: OnceLock<Mutex<Requests>> = OnceLock::new();
static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

#[derive(Default)]
struct ResponseFilter {
    replacements: Vec<(Zeroizing<Vec<u8>>, Vec<u8>)>,
    pending: Zeroizing<Vec<u8>>,
}
impl ResponseFilter {
    fn add(&mut self, secret: &str, reference: &str) {
        if secret.is_empty() {
            return;
        }
        let encoded = serde_json::to_string(secret).unwrap();
        for value in [
            secret.to_string(),
            encoded[1..encoded.len() - 1].to_string(),
        ] {
            if !self
                .replacements
                .iter()
                .any(|(key, _)| **key == value.as_bytes())
            {
                self.replacements.push((
                    Zeroizing::new(value.into_bytes()),
                    reference.as_bytes().to_vec(),
                ));
            }
        }
        self.replacements
            .sort_by_key(|(key, _)| std::cmp::Reverse(key.len()));
    }
    fn push(&mut self, bytes: &[u8], end: bool) -> Vec<u8> {
        self.pending.extend_from_slice(bytes);
        let (output, consumed) = self.filter(&self.pending, end);
        self.pending.drain(..consumed);
        output
    }
    fn filter(&self, bytes: &[u8], end: bool) -> (Vec<u8>, usize) {
        let mut offset = 0;
        let mut output = Vec::new();
        while offset < bytes.len() {
            let rest = &bytes[offset..];
            if !end
                && self
                    .replacements
                    .iter()
                    .any(|(key, _)| key.starts_with(rest) && key.len() > rest.len())
            {
                break;
            }
            if let Some((key, replacement)) = self
                .replacements
                .iter()
                .find(|(key, _)| rest.starts_with(key))
            {
                output.extend_from_slice(replacement);
                offset += key.len();
            } else {
                output.push(rest[0]);
                offset += 1;
            }
        }
        (output, offset)
    }
    fn header(&self, value: &str) -> String {
        String::from_utf8(self.filter(value.as_bytes(), true).0).unwrap_or_default()
    }
}

// Scan the caller's header once. A resolved value is opaque, including when
// it contains text which resembles another handle in the original header.
fn expand_header(
    mut input: &str,
    filter: &mut ResponseFilter,
    mut resolve: impl FnMut(&str) -> Result<Zeroizing<String>, String>,
) -> Result<Zeroizing<String>, String> {
    let mut out = Zeroizing::new(String::with_capacity(input.len()));
    while let Some(start) = input.find(SECRET_PREFIX) {
        out.push_str(&input[..start]);
        input = &input[start..];
        let reference = reference_at_start(input).ok_or("请求头中的凭据引用不完整")?;
        let secret = resolve(reference)?;
        filter.add(&secret, reference);
        out.push_str(&secret);
        input = &input[reference.len()..];
    }
    out.push_str(input);
    Ok(out)
}

#[tauri::command]
pub async fn secure_http_request(
    webview: tauri::Webview,
    request_id: String,
    url: String,
    method: String,
    headers: BTreeMap<String, String>,
    body: Option<String>,
    events: Channel<Value>,
) -> Result<(), String> {
    crate::secret_vault::trusted_webview(&webview)?;
    let (start, ready) = tokio::sync::oneshot::channel::<()>();
    let handle = tokio::spawn(async move {
        ready.await.map_err(|_| "请求已取消")?;
        let mut actual = reqwest::header::HeaderMap::new();
        let mut filter = ResponseFilter::default();
        if url.contains(SECRET_PREFIX) {
            return Err("请求地址不能包含敏感变量；正文中的变量保持原样".to_string());
        }
        for (name, value) in headers {
            let output = expand_header(&value, &mut filter, |reference| {
                crate::secret_vault::resolve(reference, "api", &url)
            })?;
            let mut header =
                reqwest::header::HeaderValue::from_str(&output).map_err(|_| "请求头值无效")?;
            if value.contains(SECRET_PREFIX) {
                header.set_sensitive(true);
            }
            actual.insert(
                reqwest::header::HeaderName::from_bytes(name.as_bytes())
                    .map_err(|_| "请求头名称无效")?,
                header,
            );
        }
        let client = CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(std::time::Duration::from_secs(30))
                    .timeout(std::time::Duration::from_secs(900))
                    .build()
                    .map_err(|_| "无法初始化安全请求".to_string())
            })
            .as_ref()
            .map_err(Clone::clone)?;
        let mut request = client
            .request(
                method
                    .parse::<reqwest::Method>()
                    .map_err(|_| "请求方法无效")?,
                &url,
            )
            .headers(actual);
        if let Some(body) = body {
            request = request.body(body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| "NetworkError: 服务连接失败")?;
        let headers: BTreeMap<String, String> = response
            .headers()
            .iter()
            .filter_map(|(name, value)| {
                value
                    .to_str()
                    .ok()
                    .map(|v| (name.to_string(), filter.header(v)))
            })
            .collect();
        events
            .send(json!({"type":"headers","status":response.status().as_u16(),"headers":headers}))
            .map_err(|_| "请求已取消")?;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "NetworkError: 读取服务响应失败")?
        {
            let safe = filter.push(&chunk, false);
            if !safe.is_empty() {
                events
                    .send(json!({"type":"chunk","data":STANDARD.encode(safe)}))
                    .map_err(|_| "请求已取消")?;
            }
        }
        let tail = filter.push(&[], true);
        if !tail.is_empty() {
            events
                .send(json!({"type":"chunk","data":STANDARD.encode(tail)}))
                .map_err(|_| "请求已取消")?;
        }
        events
            .send(json!({"type":"done"}))
            .map_err(|_| "请求已取消")?;
        Ok::<(), String>(())
    });
    {
        let mut requests = REQUESTS
            .get_or_init(|| Mutex::new(Requests::default()))
            .lock()
            .map_err(|_| "请求状态不可用")?;
        if let Some(index) = requests.cancelled.iter().position(|id| id == &request_id) {
            requests.cancelled.remove(index);
            handle.abort();
            return Err("请求已取消".into());
        }
        requests
            .running
            .insert(request_id.clone(), handle.abort_handle());
    }
    let _ = start.send(());
    let result = handle
        .await
        .map_err(|_| "请求已取消".to_string())
        .and_then(|r| r);
    if let Ok(mut requests) = REQUESTS.get().unwrap().lock() {
        requests.running.remove(&request_id);
    }
    result
}
#[tauri::command]
pub fn secure_http_cancel(webview: tauri::Webview, request_id: String) -> Result<(), String> {
    crate::secret_vault::trusted_webview(&webview)?;
    let mut requests = REQUESTS
        .get_or_init(|| Mutex::new(Requests::default()))
        .lock()
        .map_err(|_| "请求状态不可用")?;
    if let Some(handle) = requests.running.remove(&request_id) {
        handle.abort();
    } else {
        if requests.cancelled.len() >= 256 {
            requests.cancelled.remove(0);
        }
        requests.cancelled.push(request_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_expands_original_header_handles_once() {
        let mut filter = ResponseFilter::default();
        let mut seen = Vec::new();
        let value = expand_header(
            "Bearer {{secret:a}} :: {{secret:b}}{{secret:b}}",
            &mut filter,
            |reference| {
                seen.push(reference.to_owned());
                Ok(Zeroizing::new(match reference {
                    "{{secret:a}}" => "literal{{secret:b}}".into(),
                    "{{secret:b}}" => "value-b".into(),
                    _ => panic!("unexpected reference"),
                }))
            },
        )
        .unwrap();
        assert_eq!(
            value.as_str(),
            "Bearer literal{{secret:b}} :: value-bvalue-b"
        );
        assert_eq!(seen, ["{{secret:a}}", "{{secret:b}}", "{{secret:b}}"]);
        for bad in ["{{secret:}}", "{{secret:bad", "{{secret:pre{{secret:b}}"] {
            assert!(expand_header(bad, &mut filter, |_| panic!("malformed handle")).is_err());
        }
    }
    #[test]
    fn reflected_keys_are_hidden_across_every_chunk_boundary_without_corrupting_unicode() {
        let key = "test-中文-secret";
        let input = format!("data: {{\"key\":\"{}\",\"text\":\"你好\"}}\n\n", key);
        for boundary in 0..=input.len() {
            let mut filter = ResponseFilter::default();
            filter.add(key, "{{secret:api/key}}");
            let mut output = filter.push(&input.as_bytes()[..boundary], false);
            output.extend(filter.push(&input.as_bytes()[boundary..], false));
            output.extend(filter.push(&[], true));
            assert_eq!(
                String::from_utf8(output).unwrap(),
                input.replace(key, "{{secret:api/key}}")
            );
        }
    }
    #[test]
    fn headers_use_one_pass_and_do_not_consume_partial_response_bytes() {
        let mut filter = ResponseFilter::default();
        filter.add("longer-secret", "{{secret:api/key}}");
        filter.add("secret", "{{secret:api/other}}");
        assert!(filter.push(b"longer-", false).is_empty());
        assert_eq!(
            filter.header("longer-secret secret"),
            "{{secret:api/key}} {{secret:api/other}}"
        );
        assert_eq!(filter.push(b"secret", true), b"{{secret:api/key}}");
    }
    #[test]
    fn escaped_keys_and_headers_are_filtered_and_partial_nonmatches_are_preserved() {
        let mut filter = ResponseFilter::default();
        filter.add("key\"\\secret", "{{secret:key}}");
        let input = serde_json::to_vec(&json!({"key":"key\"\\secret","tail":"key"})).unwrap();
        let mut output = Vec::new();
        for byte in input {
            output.extend(filter.push(&[byte], false));
        }
        output.extend(filter.push(&[], true));
        assert_eq!(
            serde_json::from_slice::<Value>(&output).unwrap(),
            json!({"key":"{{secret:key}}","tail":"key"})
        );
        assert_eq!(
            filter.header("Bearer key\"\\secret"),
            "Bearer {{secret:key}}"
        );
    }
}
