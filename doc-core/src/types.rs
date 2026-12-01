//! Generated-type wiring. Step 2 has no shipping document kind, so the test
//! kind proves both generators and their drift check. A drawing kind replaces
//! the target with `frontend/src/types/generated/` and `TS_RS_EXPORT_DIR`; the
//! recipe and the drift-test shape stay the same.

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use ts_rs::{Config, TS};

    use crate::test_kind::{TestDoc, TestFeature, TestMutation};

    fn fixture_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("generated")
            .join(name)
    }

    fn compare_or_write(name: &str, generated: &str) {
        let path = fixture_path(name);
        if std::env::var("UPDATE_GENERATED").ok().as_deref() == Some("1") {
            fs::create_dir_all(path.parent().expect("fixture has a parent"))
                .expect("the generated fixture directory is writable");
            fs::write(&path, generated).expect("the generated fixture is writable");
            return;
        }
        let current = fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("missing {}; run `just doc-types`", path.display()));
        assert_eq!(
            current,
            generated,
            "{} is stale; run `just doc-types`",
            path.display()
        );
    }

    #[test]
    fn generated_types_are_current() {
        let config = Config::default();
        let ts = TestDoc::export_to_string(&config).expect("the test document exports TypeScript");
        compare_or_write("TestDoc.ts", &ts);

        let feature_ts =
            TestFeature::export_to_string(&config).expect("the test feature exports TypeScript");
        compare_or_write("TestFeature.ts", &feature_ts);

        let mutation_ts =
            TestMutation::export_to_string(&config).expect("the test mutation exports TypeScript");
        compare_or_write("TestMutation.ts", &mutation_ts);

        let schema = schemars::schema_for!(TestDoc);
        let schema_json =
            serde_json::to_string_pretty(&schema).expect("the schema serialises") + "\n";
        compare_or_write("TestDoc.schema.json", &schema_json);
    }
}
