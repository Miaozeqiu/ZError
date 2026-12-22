// 独立控制台程序，不加载 zerror_lib 或 CEF。
#[path = "../cli/client.rs"]
mod client;
#[cfg(all(windows, debug_assertions))]
#[path = "../dev_profile.rs"]
mod dev_profile;

fn main() {
    std::process::exit(client::main(std::env::args().skip(1).collect()));
}
