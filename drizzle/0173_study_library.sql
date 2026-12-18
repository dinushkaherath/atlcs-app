CREATE TABLE study_library (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));
