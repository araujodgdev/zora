fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "desktop_info",
                "open_external_url",
                "acp_status",
                "acp_connect",
                "acp_authenticate",
                "acp_new_session",
                "acp_prompt",
                "acp_cancel",
                "acp_respond_permission",
                "acp_disconnect",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
