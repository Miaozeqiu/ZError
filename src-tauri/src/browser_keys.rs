use serde_json::Value;

pub struct Key {
    pub name: String,
    pub code: String,
    pub vk: i64,
    pub modifiers: u32,
}

pub fn modifiers(value: &Value) -> Result<u32, String> {
    if value.is_null() {
        return Ok(0);
    }
    let entries = value.as_array().ok_or("修饰键格式无效")?;
    let mut mask = 0;
    for entry in entries {
        let bit = match entry.as_str() {
            Some("Alt") => 1,
            Some("Control") => 2,
            Some("Meta") => 4,
            Some("Shift") => 8,
            _ => return Err("不支持的修饰键".into()),
        };
        if mask & bit != 0 {
            return Err("修饰键不能重复".into());
        }
        mask |= bit;
    }
    Ok(mask)
}

pub fn resolve(raw: &str, modifiers: u32) -> Result<Key, String> {
    let (name, code, vk) = match raw {
        "Enter" | "Return" => ("Enter", "Enter", 13),
        "Tab" => ("Tab", "Tab", 9),
        "Escape" | "Esc" => ("Escape", "Escape", 27),
        "Backspace" => ("Backspace", "Backspace", 8),
        "Delete" => ("Delete", "Delete", 46),
        "ArrowUp" | "Up" => ("ArrowUp", "ArrowUp", 38),
        "ArrowDown" | "Down" => ("ArrowDown", "ArrowDown", 40),
        "ArrowLeft" | "Left" => ("ArrowLeft", "ArrowLeft", 37),
        "ArrowRight" | "Right" => ("ArrowRight", "ArrowRight", 39),
        "Space" | " " => (" ", "Space", 32),
        "Home" => ("Home", "Home", 36),
        "End" => ("End", "End", 35),
        "PageUp" => ("PageUp", "PageUp", 33),
        "PageDown" => ("PageDown", "PageDown", 34),
        letter if letter.len() == 1 && letter.as_bytes()[0].is_ascii_alphabetic() => {
            let upper = letter.as_bytes()[0].to_ascii_uppercase();
            let ch = if modifiers & 8 != 0 {
                upper
            } else {
                upper.to_ascii_lowercase()
            };
            return Ok(Key {
                name: char::from(ch).to_string(),
                code: format!("Key{}", char::from(upper)),
                vk: i64::from(upper),
                modifiers,
            });
        }
        _ => return Err("不支持的按键".into()),
    };
    Ok(Key {
        name: name.into(),
        code: code.into(),
        vk,
        modifiers,
    })
}

impl Key {
    pub fn text(&self) -> &str {
        if self.modifiers & 7 != 0 {
            return "";
        }
        match self.name.as_str() {
            "Enter" => "\r",
            key if key.len() == 1 => key,
            _ => "",
        }
    }
}
