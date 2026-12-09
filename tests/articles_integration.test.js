// The legacy runner opened the real memo database and asserted that a local
// Git export implied deployment. Keep this entry point, using isolated lifecycle,
// HTTP and migration tests instead. CRUD/citation coverage is included there.
import './article_lifecycle_refactor.test.js';
