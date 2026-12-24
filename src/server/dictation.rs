//! Speaking into a message box: carries one recording from the page to the
//! dictation service and its words back. The service's token and address stay
//! here. Spec: docs/guides/session-for-you.md, "Speaking".

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as ServiceMessage;

use super::AppState;

/// The longest recording, so a forgotten microphone stops costing money.
const LONGEST: Duration = Duration::from_secs(10 * 60);
const CONNECT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
struct Service {
    host: String,
    ssh_user: String,
    ssh_key: PathBuf,
    port: u16,
    token: String,
}

fn load(home: &Path) -> Option<Service> {
    let file = std::fs::read(home.join(".config/ptt-dictate/config.json")).ok()?;
    let mut service: Service = serde_json::from_slice(&file).ok()?;
    if let Ok(rest) = service.ssh_key.strip_prefix("~") {
        service.ssh_key = home.join(rest);
    }
    Some(service)
}

fn service() -> Option<Service> {
    load(&dirs::home_dir()?)
}

pub async fn get_dictation(State(state): State<Arc<AppState>>) -> Response {
    let available = !state.read_only && !state.cityhall_mode && service().is_some();
    Json(serde_json::json!({ "available": available })).into_response()
}

pub async fn dictation_ws(ws: WebSocketUpgrade, State(state): State<Arc<AppState>>) -> Response {
    if let Some(response) =
        super::api::cityhall_block(&state).or_else(|| super::api::read_only_block(&state))
    {
        return response;
    }
    let Some(service) = service() else {
        return axum::http::StatusCode::NOT_FOUND.into_response();
    };
    ws.protocols(["aoe-auth"])
        .on_upgrade(move |page| async move {
            if let Err(e) = record(page, service).await {
                tracing::warn!(target: "dictation", "recording broke off: {e:#}");
            }
        })
        .into_response()
}

async fn record(page: WebSocket, service: Service) -> anyhow::Result<()> {
    // The key only allows forwarding to the service's port, so ssh is the wire
    // itself and nothing listens on this machine.
    let mut ssh = tokio::process::Command::new("ssh")
        .args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-i"])
        .arg(&service.ssh_key)
        .arg("-W")
        .arg(format!("127.0.0.1:{}", service.port))
        .arg(format!("{}@{}", service.ssh_user, service.host))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let (Some(out), Some(input)) = (ssh.stdout.take(), ssh.stdin.take()) else {
        anyhow::bail!("ssh gave no pipes");
    };
    relay(page, tokio::io::join(out, input), &service.token).await
}

/// Sound and `end` one way, words the other, until either side closes.
async fn relay<S>(mut page: WebSocket, wire: S, token: &str) -> anyhow::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut request = "ws://127.0.0.1/?mode=live".into_client_request()?;
    request
        .headers_mut()
        .insert("authorization", format!("Bearer {token}").parse()?);
    let connected =
        tokio::time::timeout(CONNECT, tokio_tungstenite::client_async(request, wire)).await;
    let mut service = match connected {
        Ok(Ok((service, _))) => service,
        failed => {
            let _ = page.send(Message::Close(None)).await;
            anyhow::bail!(match failed {
                Ok(Err(e)) => format!("dictation service refused: {e}"),
                _ => "dictation service did not answer".to_string(),
            });
        }
    };
    let deadline = tokio::time::sleep(LONGEST);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            from_page = page.next() => match from_page {
                Some(Ok(Message::Binary(sound))) => {
                    service.send(ServiceMessage::Binary(sound)).await?;
                }
                Some(Ok(Message::Text(text))) if text.as_str() == "end" => {
                    service.send(ServiceMessage::Text("end".into())).await?;
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            from_service = service.next() => match from_service {
                Some(Ok(ServiceMessage::Text(words))) => {
                    page.send(Message::Text(words.as_str().into())).await?;
                }
                Some(Ok(ServiceMessage::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            () = &mut deadline => break,
        }
    }
    let _ = service.close(None).await;
    let _ = page.send(Message::Close(None)).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response as Handshake};

    /// A page, the relay and a pretend service: sound and `end` arrive there
    /// with the token, words come back, and the page never sees the token.
    #[tokio::test]
    async fn sound_goes_in_words_come_back_and_the_token_stays() -> anyhow::Result<()> {
        let app = axum::Router::new().route(
            "/",
            axum::routing::get(|ws: WebSocketUpgrade| async {
                ws.on_upgrade(|page| async {
                    let (near, far) = tokio::io::duplex(64 * 1024);
                    let service = tokio::spawn(async move {
                        let check = |request: &Request, answer: Handshake| {
                            assert_eq!(request.headers()["authorization"], "Bearer t0ken");
                            assert_eq!(request.uri().query(), Some("mode=live"));
                            Ok(answer)
                        };
                        let mut ws = tokio_tungstenite::accept_hdr_async(far, check)
                            .await
                            .unwrap();
                        assert_eq!(
                            ws.next().await.unwrap().unwrap().into_data().as_ref(),
                            [1, 2]
                        );
                        assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "end");
                        ws.send(ServiceMessage::Text(r#"{"end": true}"#.into()))
                            .await
                            .unwrap();
                        while let Some(Ok(_)) = ws.next().await {}
                    });
                    relay(page, near, "t0ken").await.unwrap();
                    service.await.unwrap();
                })
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        tokio::spawn(async move { axum::serve(listener, app).await });
        let (mut page, _) = tokio_tungstenite::connect_async(format!("ws://{address}/")).await?;
        page.send(ServiceMessage::Binary(vec![1, 2].into())).await?;
        page.send(ServiceMessage::Text("end".into())).await?;
        assert_eq!(page.next().await.unwrap()?.to_text()?, r#"{"end": true}"#);
        page.close(None).await?;
        Ok(())
    }

    #[test]
    fn there_is_no_microphone_without_a_complete_service_file() -> anyhow::Result<()> {
        let home = tempfile::tempdir()?;
        assert!(load(home.path()).is_none());
        let dir = home.path().join(".config/ptt-dictate");
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join("config.json"), r#"{"host": "h"}"#)?;
        assert!(load(home.path()).is_none());
        std::fs::write(
            dir.join("config.json"),
            r#"{"host": "h", "ssh_user": "u", "ssh_key": "~/k", "port": 1, "token": "t", "local_port": 2}"#,
        )?;
        assert_eq!(load(home.path()).unwrap().ssh_key, home.path().join("k"));
        Ok(())
    }
}
