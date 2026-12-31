//! Run with clone.native.py. Uses disposable identities and the real offline
//! command registry. No peers, public chain or node profile are required.
use epix_core::Address;
use epix_ui::{command::WRAPPER_ID_BASE, state::AppState, CommandRegistry, WsSession};
use epix_xite::{Xite, XiteStorage};
use serde_json::{json, Value};
use std::{env, path::Path, sync::Arc};

type State = Arc<AppState>;
const ITEM: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TITLE: &str = "Public example for clone isolation";
const FILE_NAME: &str = "discover-test.pdf";

async fn clone_xite(state: &State, source: &str) -> String {
    // Simulate the user approving the wrapper's clone prompt. All listing
    // and voting commands below use a normal, non-elevated Xite session.
    let wrapper = WsSession::new_wrapper(state.clone(), Some(source.to_owned()));
    let result = CommandRegistry::with_defaults()
        .dispatch(
            &wrapper,
            "siteClone",
            &json!({"address": source, "redirect": false}),
            WRAPPER_ID_BASE,
        )
        .await
        .unwrap();
    let address = result["address"].as_str().unwrap();
    assert_ne!(address, source);
    assert!(state.xite_owned(address).await);
    assert!(state.xite_privatekey(address).await.is_some());
    let root = state.content(address).await.unwrap();
    let previous = state.content(source).await.unwrap();
    assert_eq!(root["cloned_from"], source);
    assert_eq!(
        root["title"],
        format!("My {}", previous["title"].as_str().unwrap())
    );
    assert_eq!(root["files"], previous["files"]);
    address.to_owned()
}

async fn command(state: &State, index: &str, name: &str, args: Value) -> Result<Value, String> {
    let page = WsSession::new(state.clone(), Some(index.to_owned()));
    CommandRegistry::with_defaults()
        .dispatch(&page, name, &args, 1)
        .await
}

async fn list(state: &State, index: &str) -> Value {
    let view = command(state, index, "communityIndexList", json!({}))
        .await
        .unwrap();
    assert_eq!(view["itemListings"], true);
    assert_eq!(view["itemVotes"], true);
    view
}

async fn voting(state: &State, index: &str, enabled: bool) -> Result<Value, String> {
    command(
        state,
        index,
        "communityIndexSetModeration",
        json!({"enabled":enabled,"expected":!enabled}),
    )
    .await
}

async fn check_blank(state: &State, index: &str) {
    let storage = XiteStorage::new(state.xite_dir(index).unwrap());
    let mut xite = Xite::new(Address::parse(index).unwrap(), storage.clone());
    assert!(xite.load_content().unwrap());
    let root = xite.content.unwrap();
    assert_eq!(root["address"], index);
    assert!(root["signs"][index].is_string());
    assert_eq!(root["cloneable"], true);
    assert_eq!(root["postmessage_nonce_security"], true);
    for field in ["merged_type", "prerequisites", "lockr_manager"] {
        assert!(root.get(field).is_none(), "unexpected {field}");
    }
    assert_eq!(
        root["settings"],
        json!({"communityIndex":{
            "version":1, "minimum":10, "percent":75, "submissions":"xid",
            "itemListings":true, "blocked":[]
        }})
    );
    assert!(state.list_modified_files(index).await.is_empty());
    let files = root["files"].as_object().unwrap();
    assert!(files.contains_key("index.html"));
    // EpixNet writes its own unsigned, local cache while signing a clone.
    assert!(!files.contains_key(".sign-cache.json"));
    for name in storage.list_files().unwrap() {
        assert!(
            matches!(name.as_str(), "content.json" | ".sign-cache.json")
                || files.contains_key(&name),
            "unexpected {name}"
        );
    }
    let view = list(state, index).await;
    assert_eq!(view["moderation"], true);
    assert_eq!(view["canSetModeration"], state.xite_owned(index).await);
    assert_eq!(view["entries"], json!([]));
    assert_eq!(view["counts"], json!({}));
    let snapshot = state.community_export(index).await.unwrap();
    let raw: Value = serde_json::from_slice(&snapshot).unwrap();
    assert_eq!(raw["index"], index);
    assert_eq!(raw["entries"], json!([]));
    assert_eq!(raw["votes"], json!([]));
}

fn submission(address: &str) -> Value {
    json!({"address":address, "itemId":ITEM, "slot":"listing", "value":{
        "version":1, "name":FILE_NAME, "type":"application/pdf", "size":4096,
        "title":TITLE, "description":"Offline sample", "revision":"b".repeat(64)
    }})
}

async fn publish(state: &State, index: &str, record: &Value) -> Value {
    let result = command(state, index, "communityIndexPut", record.clone())
        .await
        .unwrap();
    assert_eq!(result, "ok");
    let view = list(state, index).await;
    assert_eq!(view["entries"].as_array().unwrap().len(), 1);
    let entry = &view["entries"][0];
    assert_eq!(entry["address"], record["address"]);
    assert_eq!(entry["itemId"], ITEM);
    assert_eq!(entry["slot"], "listing");
    assert_eq!(entry["value"], record["value"]);
    assert_eq!(entry["xid"], "discoverauthor.epix");
    view
}

async fn vote(state: &State, index: &str, address: &str, voter: usize) {
    let identity = state
        .test_support_link_identity(&format!("discovervoter{voter}"))
        .await;
    state.identity_select(index, Some(&identity)).await.unwrap();
    let reason = if voter < 4 { "keep" } else { "abuse" };
    let ballot = json!({"address":address, "itemId":ITEM, "reason":reason});
    assert_eq!(
        command(state, index, "communityIndexVote", ballot)
            .await
            .unwrap(),
        "ok"
    );
}

#[tokio::main]
async fn main() {
    let bundle = env::args_os().nth(1).unwrap();
    let state =
        AppState::with_data_dir("discover-test", env::current_dir().unwrap().join("profile"));
    let imported = state.import_bundle(Path::new(&bundle)).await.unwrap();
    assert_eq!(imported.len(), 1);
    let source = &imported[0];
    assert!(state.xite_privatekey(source).await.is_none());
    check_blank(&state, source).await;

    assert!(voting(&state, source, false).await.is_err());
    let first = clone_xite(&state, source).await;
    check_blank(&state, &first).await;
    let author = state.test_support_link_identity("discoverauthor").await;
    state.identity_select(&first, Some(&author)).await.unwrap();
    let record = submission(source);
    let original = publish(&state, &first, &record).await;
    let key = original["entries"][0]["key"].as_str().unwrap();
    vote(&state, &first, source, 0).await;
    assert_eq!(list(&state, &first).await["counts"][key]["total"], 1);

    voting(&state, &first, false).await.unwrap();
    assert_eq!(list(&state, &first).await["moderation"], false);
    let ballot = json!({"address":source,"itemId":ITEM,"reason":"keep"});
    assert!(command(&state, &first, "communityIndexVote", ballot)
        .await
        .unwrap_err()
        .contains("voting is off"));

    // Clone a populated directory. Neither its submissions nor its votes
    // should be present, even though its signed application files are copied.
    let second = clone_xite(&state, &first).await;
    assert_ne!(&second, source);
    check_blank(&state, &second).await;
    state.identity_select(&second, Some(&author)).await.unwrap();
    let independent = publish(&state, &second, &record).await;
    assert_eq!(independent["counts"], json!({}));
    let second_snapshot = state.community_export(&second).await.unwrap();

    state.identity_select(&first, Some(&author)).await.unwrap();
    let mut withdrawal = record.clone();
    withdrawal["value"] = Value::Null;
    assert_eq!(
        command(&state, &first, "communityIndexPut", withdrawal)
            .await
            .unwrap(),
        "ok"
    );
    assert_eq!(list(&state, &first).await["entries"], json!([]));
    assert_eq!(list(&state, &second).await, independent);
    publish(&state, &first, &record).await;

    voting(&state, &first, true).await.unwrap();
    assert_eq!(list(&state, &first).await["counts"][key]["total"], 1);
    for voter in 1..16 {
        vote(&state, &first, source, voter).await;
        let view = list(&state, &first).await;
        let count = &view["counts"][key];
        assert_eq!(count["total"], voter + 1);
        assert_eq!(count["remove"], (voter + 1).saturating_sub(4));
        assert_eq!(count["removed"], voter == 15);
        assert_eq!(view["entries"].as_array().unwrap().is_empty(), voter == 15);
    }
    let proof = String::from_utf8(state.community_export(&first).await.unwrap()).unwrap();
    for private in [ITEM, TITLE, FILE_NAME, source.as_str()] {
        assert!(
            !proof.contains(private),
            "removed listing leaked in the public snapshot"
        );
    }
    state.identity_select(&first, Some(&author)).await.unwrap();
    assert!(command(&state, &first, "communityIndexPut", record)
        .await
        .is_err());
    assert_eq!(list(&state, &second).await, independent);
    assert_eq!(
        state.community_export(&second).await.unwrap(),
        second_snapshot
    );
    check_blank(&state, source).await;
    println!("Two signed clones passed. Withdrawal and 12 of 16 removal votes affected only the first directory.");
}
