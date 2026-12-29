//! Some .doc exporters store UTF-8 HTML in an OLE WordDocument stream.
//! Tokenize it locally. Never render the page, evaluate scripts or fetch resources.
use html5ever::tokenizer::{
    states::{Rawtext, ScriptData},
    BufferQueue, CharacterTokens, StartTag, Tag, TagToken, Token, TokenSink, TokenSinkResult,
    Tokenizer,
};
use std::{
    cell::RefCell,
    io::{Cursor, Read},
};

const OLE: &[u8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
const LIMIT: u64 = 40 * 1024 * 1024;

pub(super) fn paragraphs(data: &[u8]) -> Result<Option<Vec<String>>, String> {
    let mut embedded = Vec::new();
    let bytes = if data.starts_with(OLE) {
        let mut compound = cfb::CompoundFile::open(Cursor::new(data))
            .map_err(|_| "无法打开 Word 复合文档，请检查文件是否完整")?;
        let stream = compound
            .open_stream("/WordDocument")
            .map_err(|_| "未找到 Word 正文，请先解密或另存为 .docx")?;
        if stream.len() > LIMIT || stream.len() > data.len() as u64 {
            return Err("Word 正文长度无效或超过 40 MB".into());
        }
        stream
            .take(LIMIT + 1)
            .read_to_end(&mut embedded)
            .map_err(|_| "无法读取 Word 正文")?;
        embedded.as_slice()
    } else {
        data
    };
    let bytes = bytes
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(bytes)
        .trim_ascii_start();
    if ![b"<!doctype html".as_slice(), b"<html", b"<body"]
        .iter()
        .any(|prefix| {
            bytes
                .get(..prefix.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        })
    {
        return Ok(None);
    }
    let html =
        std::str::from_utf8(bytes).map_err(|_| "网页格式的 Word 正文不是 UTF-8，请另存为 .docx")?;
    let queue = BufferQueue::default();
    queue.push_back(html.into());
    let tokenizer = Tokenizer::new(TextSink::default(), Default::default());
    let _ = tokenizer.feed(&queue);
    tokenizer.end();
    let mut text = tokenizer.sink.0.into_inner();
    text.finish_line();
    text.finish_section();
    Ok(Some(text.sections))
}

#[derive(Default)]
struct Text {
    sections: Vec<String>,
    section: String,
    line: String,
    heading: bool,
    numbered: bool,
    head: bool,
    skip: Option<String>,
}

impl Text {
    fn finish_section(&mut self) {
        if !self.section.is_empty() {
            self.sections.push(std::mem::take(&mut self.section));
        }
    }

    fn finish_line(&mut self) {
        let line = self.line.split_whitespace().collect::<Vec<_>>().join(" ");
        self.line.clear();
        let heading = std::mem::take(&mut self.heading);
        if line.is_empty() {
            return;
        }
        // Keep the lines under a numbered heading together during pagination.
        let numbered = heading
            && line
                .split_once('、')
                .is_some_and(|(n, _)| n.parse::<u32>().is_ok());
        if numbered || !self.numbered {
            self.finish_section();
            self.numbered = numbered;
        }
        if !self.section.is_empty() {
            self.section.push('\n');
        }
        self.section.push_str(&line);
    }

    fn image(&mut self, tag: &Tag) {
        let attr = |name: &str| {
            tag.attrs
                .iter()
                .find(|a| a.name.local.as_ref() == name)
                .map(|a| a.value.trim())
                .filter(|s| !s.is_empty())
        };
        // Embedded previews often have the original resource URL in srcurl.
        let image = [attr("src"), attr("srcurl")]
            .into_iter()
            .flatten()
            .find(|value| {
                value.len() <= 4096
                    && (value.starts_with("https://") || value.starts_with("http://"))
                    && !value.contains(char::is_whitespace)
                    && url::Url::parse(value).is_ok_and(|url| {
                        url.has_host() && url.username().is_empty() && url.password().is_none()
                    })
            });
        self.line.push(' ');
        self.line
            .push_str(image.or_else(|| attr("alt")).unwrap_or("[图片未提取]"));
        self.line.push(' ');
    }
}

#[derive(Default)]
struct TextSink(RefCell<Text>);

impl TokenSink for TextSink {
    type Handle = ();

    fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
        let mut text = self.0.borrow_mut();
        match token {
            CharacterTokens(s) if !text.head && text.skip.is_none() => text.line.push_str(&s),
            TagToken(tag) => {
                let name = tag.name.as_ref();
                let start = tag.kind == StartTag;
                if let Some(skip) = &text.skip {
                    if !start && name == skip {
                        text.skip = None;
                    }
                } else if start
                    && matches!(
                        name,
                        "script" | "style" | "title" | "iframe" | "template" | "noscript"
                    )
                {
                    text.skip = Some(name.to_string());
                    return TokenSinkResult::RawData(if name == "script" {
                        ScriptData
                    } else {
                        Rawtext
                    });
                } else if name == "head" {
                    text.head = start;
                } else if name == "body" {
                    text.head = false;
                } else if !text.head {
                    match name {
                        "div" | "p" | "br" | "li" | "tr" | "hr" | "section" | "h1" | "h2"
                        | "h3" => text.finish_line(),
                        "td" | "th" => text.line.push(' '),
                        "strong" | "b" if start => text.heading = true,
                        "img" if start => text.image(&tag),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        TokenSinkResult::Continue
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn ole(text: &[u8]) -> Vec<u8> {
        let mut doc = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        doc.create_stream("/WordDocument")
            .unwrap()
            .write_all(text)
            .unwrap();
        doc.into_inner().into_inner()
    }

    #[test]
    fn word_export_in_compound_stream_and_html_with_a_doc_suffix() {
        let html = r#"﻿<!DOCTYPE HTML><html><head><title>ignore me</title><style>div {}</style></head>
          <body><div><p>示例</p><script>if (a < b) {x = "<div>答案：C</div>"}</script>
          <div><p><strong><span>1、</span>甲&nbsp;&amp; 乙</strong></p></div>
          <div><span>A、</span><p><img src="data:image/png;base64,AA==" srcurl="https://example.org/a"></p></div>
          <div><span>B、</span>乙</div><div><span>答案：</span></div>
          <div>解析：保留在原文</div><br>
          <div><strong><span>2、</span>判断<br>A.正确<br>B.错误</strong></div>
          <div>答案：错误</div></div></body></html>"#;
        for input in [ole(html.as_bytes()), html.as_bytes().to_vec()] {
            let out = paragraphs(&input).unwrap().unwrap();
            assert_eq!(
                out,
                [
                    "示例",
                    "1、甲 & 乙\nA、\nhttps://example.org/a\nB、乙\n答案：\n解析：保留在原文",
                    "2、判断\nA.正确\nB.错误\n答案：错误",
                ]
            );
        }
    }

    #[test]
    fn ordinary_html_is_inert_and_does_not_emit_scripts_or_unusable_image_sources() {
        let input = br#"<html><body><p>One</p><p>Two</p><iframe>bad</iframe>
            <p><img src="file:///x" alt="a"><img src="javascript:bad()" alt="b"></p></body></html>"#;
        assert_eq!(paragraphs(input).unwrap().unwrap(), ["One", "Two", "a b"]);
    }

    #[test]
    fn leaves_other_doc_readers_alone_and_reports_corrupt_containers() {
        for input in [ole(b"\xec\xa5\x00\xff"), br"{\rtf1 Hello}".to_vec()] {
            assert!(paragraphs(&input).unwrap().is_none());
        }
        assert!(paragraphs(OLE).is_err());
        assert!(paragraphs(&ole(b"<html>\xff")).is_err());
    }
}
