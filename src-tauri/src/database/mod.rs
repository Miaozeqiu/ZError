//! SQLite 按域拆：questions / practice / study_graph / request_logs。前端门面是 src/services/app/database.ts。

pub mod conn;
pub mod forgetting;
pub mod practice;
pub mod query_match;
pub mod questions;
mod question_search;
pub mod request_logs;
pub mod schema;
pub mod study_graph;
pub mod types;

pub use conn::{file_exists, get_username};
pub use practice::*;
pub use questions::*;
mod folder_deletion;
pub use folder_deletion::*;
pub use question_search::{search_questions_fuzzy, search_questions_page};
pub use request_logs::*;
pub use schema::init_database_schema;
pub use study_graph::*;
pub use types::*;
