import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createArticleEngine } from "../services/articleEngine.js";

test("isolated lifecycle preserves metadata, source rows and Git boundaries", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-test-"));
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE memos(id TEXT PRIMARY KEY,content TEXT,category TEXT,tags_json TEXT,images_json TEXT,created_at TEXT,provenance TEXT)",
  );
  const e = createArticleEngine({ getDB: () => db });
  const posts = path.join(root, "src/content/blog");
  fs.mkdirSync(posts, { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  fs.writeFileSync(path.join(root, "unrelated.txt"), "base");
  git("add", ".");
  git("commit", "-m", "initial");
  const a = e.createArticle({
    title: "Test",
    slug: "test",
    format: "note",
    entities: ["a,b"],
    comments: false,
  });
  e.updateArticle(a.id, { content_md: "Hello" });
  assert.equal(e.getArticleById(a.id).format, "note");
  assert.equal(e.getArticleById(a.id).comments, false);
  assert.throws(
    () => e.updateArticle(a.id, { format: "bad" }),
    /Invalid format/,
  );
  fs.writeFileSync(
    path.join(posts, "test.md"),
    '---\ncustom:\n  nested: ["a,b", "c"]\npubDate: 2020-01-01\n---\nold',
  );
  await e.exportArticleToLocal(a.id, posts);
  const parsed = e.parseFrontMatter(
    fs.readFileSync(path.join(posts, "test.md"), "utf8"),
  );
  assert.deepEqual(parsed.fields.custom, { nested: ["a,b", "c"] });
  assert.equal(parsed.fields.layout, undefined);
  assert.equal(parsed.fields.pubDate, "2020-01-01");
  assert.equal(e.getArticleById(a.id).status, "draft");
  assert.equal(e.getArticleById(a.id).git_synced_at, null);
  fs.writeFileSync(path.join(root, "unrelated.txt"), "staged");
  git("add", "unrelated.txt");
  fs.mkdirSync(path.join(root, "public/images/posts/test"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(root, "public/images/posts/test/a.png"), "image");
  e.updateArticle(a.id, { content_md: "![image](/images/posts/test/a.png)" });
  await e.publishArticleToGit(a.id, posts);
  assert.equal(git("diff", "--cached", "--name-only").trim(), "unrelated.txt");
  assert.match(git("show", "--name-only", "--format=", "HEAD"), /a.png/);
  await e.publishArticleToGit(a.id, posts);
  const keep = e.createArticle({
    title: "Keep",
    slug: "keep",
    status: "archived",
  });
  await e.importLocalPosts(posts);
  assert.equal(e.getArticleById(keep.id).status, "archived");
  assert.equal(e.getArticleById(a.id).status, "draft");
  const before = e.getArticleById(a.id).git_synced_at;
  e.updateArticle(a.id, { content_md: "different" });
  git("config", "user.name", "");
  await assert.rejects(e.publishArticleToGit(a.id, posts));
  assert.equal(e.getArticleById(a.id).git_synced_at, before);
  assert.equal(git("diff", "--cached", "--name-only").trim(), "unrelated.txt");
  db.close();
});

test("additive migration retains legacy article and memo citations", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE memos(id TEXT PRIMARY KEY,content TEXT,category TEXT,tags_json TEXT,images_json TEXT,created_at TEXT,provenance TEXT);
 CREATE TABLE articles(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,category_pillar TEXT NOT NULL,tags_json TEXT DEFAULT '[]',summary TEXT DEFAULT '',content_md TEXT DEFAULT '',status TEXT DEFAULT 'draft',created_at TEXT,updated_at TEXT,published_at TEXT,git_synced_at TEXT);
 INSERT INTO articles(id,slug,title,category_pillar,created_at,updated_at) VALUES('legacy','legacy','Legacy','narrative','2020','2020');
 INSERT INTO memos(id,content,tags_json,images_json) VALUES('memo','source','[]','[]');
 CREATE TABLE article_memo_cites(article_id TEXT,memo_id TEXT,created_at TEXT,PRIMARY KEY(article_id,memo_id));
 INSERT INTO article_memo_cites VALUES('legacy','memo','2020');`);
  const e = createArticleEngine({ getDB: () => db });
  const article = e.getArticleById("legacy");
  assert.equal(article.title, "Legacy");
  assert.equal(article.cited_memos.length, 1);
  assert.deepEqual(article.frontmatter, {});
  e.updateArticle("legacy", { format: "note" });
  assert.equal(e.getArticleById("legacy").format, "note");
  db.close();
});

test("invalid frontmatter, traversal, staged overwrite, and HTTP metadata contract", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE memos(id TEXT PRIMARY KEY,content TEXT,category TEXT,tags_json TEXT,images_json TEXT,created_at TEXT,provenance TEXT)",
  );
  const e = createArticleEngine({ getDB: () => db });
  assert.throws(
    () => e.parseFrontMatter("---\ntitle: unfinished"),
    /unterminated/,
  );
  assert.throws(
    () => e.parseFrontMatter("---\na: 1\na: 2\n---"),
    /Invalid frontmatter/,
  );
  assert.throws(
    () => e.createArticle({ title: "x", frontmatter: { layout: "post" } }),
    /Invalid layout/,
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-boundary-"));
  const posts = path.join(root, "posts");
  fs.mkdirSync(posts);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  fs.writeFileSync(path.join(root, "initial"), "x");
  git("add", ".");
  git("commit", "-m", "init");
  const a = e.createArticle({ title: "x", slug: "x", content_md: "DB" });
  const file = path.join(posts, "2020-01-01-x.md");
  fs.writeFileSync(file, "---\ndate: 2020-01-01\n---\nuser work");
  git("add", ".");
  await assert.rejects(e.publishArticleToGit(a.id, posts), /staged/);
  assert.match(fs.readFileSync(file, "utf8"), /user work/);
  git("reset");
  await e.exportArticleToLocal(a.id, posts);
  assert.equal(
    e.parseFrontMatter(fs.readFileSync(file, "utf8")).fields.pubDate,
    "2020-01-01",
  );
  e.updateArticle(a.id, {
    content_md: "![x](/images/posts/x/../../outside.png)",
  });
  await assert.rejects(e.publishArticleToGit(a.id, posts), /traversal/);
  const { createArticleRouter } = await import("../routes/articles.js");
  const { default: express } = await import("express");
  const app = express();
  app.use(express.json());
  app.use("/api/articles", createArticleRouter({ ...e, PILLARS: {} }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/api/articles";
    const invalid = await fetch(url + "/" + a.id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: 123 }),
    });
    assert.equal(invalid.status, 400);
    const valid = await fetch(url + "/" + a.id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format: "note", entities: ["Work"] }),
    });
    assert.equal(valid.status, 200);
    const detail = await (await fetch(url + "/" + a.id)).json();
    assert.equal(detail.data.format, "note");
    assert.deepEqual(detail.data.frontmatter.entities, ["Work"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("isolated CRUD, citations and header body whitespace", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE memos(id TEXT PRIMARY KEY,content TEXT,category TEXT,tags_json TEXT,images_json TEXT,created_at TEXT,provenance TEXT); INSERT INTO memos(id,content,tags_json,images_json) VALUES('source','text','[]','[]')",
  );
  const e = createArticleEngine({ getDB: () => db });
  assert.equal(
    e.parseFrontMatter("---\ntitle: x\n---\n\n    code").body,
    "\n    code",
  );
  assert.throws(
    () => e.createArticle({ title: "x", slug: 123 }),
    /Invalid slug/,
  );
  const a = e.createArticle({ title: "A", slug: "a" });
  assert.equal(e.getArticles().length, 1);
  e.citeMemo(a.id, "source");
  assert.equal(e.getArticleById(a.id).cited_memos.length, 1);
  e.citeMemo(a.id, "source", "remove");
  assert.equal(e.getArticleById(a.id).cited_memos.length, 0);
  e.updateArticle(a.id, { title: "Updated" });
  assert.equal(e.getArticleById(a.id).title, "Updated");
  assert.equal(e.deleteArticle(a.id), true);
  assert.equal(e.getArticleById(a.id), null);
  db.close();
});

test("legacy 4-pillar or 5-pillar CHECK constraint upgrades cleanly to 3 canonical entries without losing citations", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE memos(id TEXT PRIMARY KEY,content TEXT,category TEXT,tags_json TEXT,images_json TEXT,created_at TEXT,provenance TEXT);
    CREATE TABLE articles(
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      category_pillar TEXT NOT NULL CHECK (category_pillar IN ('engineering', 'games', 'narrative', 'ai_universe', 'tools')),
      tags_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      content_md TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT,
      git_synced_at TEXT,
      frontmatter_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE article_memo_cites(
      article_id TEXT NOT NULL,
      memo_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(article_id, memo_id),
      FOREIGN KEY(article_id) REFERENCES articles(id) ON DELETE CASCADE,
      FOREIGN KEY(memo_id) REFERENCES memos(id) ON DELETE CASCADE
    );
    INSERT INTO memos(id,content,tags_json,images_json) VALUES('m1','src','[]','[]');
    INSERT INTO articles(id,slug,title,category_pillar,created_at,updated_at) VALUES('a1','old-post','Old','games','2026-01-01','2026-01-01');
    INSERT INTO articles(id,slug,title,category_pillar,created_at,updated_at) VALUES('a2','old-ai','OldAI','ai_universe','2026-01-01','2026-01-01');
    INSERT INTO article_memo_cites VALUES('a1','m1','2026-01-01');`);
  const e = createArticleEngine({ getDB: () => db });
  const created = e.createArticle({
    title: "World Note",
    slug: "world-note",
    category_pillar: "world",
    series: { name: "测试系列", order: 1, label: "第一篇" },
  });
  assert.equal(e.getArticleById(created.id).category_pillar, "world");
  assert.deepEqual(e.getArticleById(created.id).frontmatter.series, {
    name: "测试系列",
    order: 1,
    label: "第一篇",
  });
  assert.throws(
    () => e.updateArticle(created.id, { series: { name: "" } }),
    /Invalid series/,
  );
  assert.equal(e.getArticleById("a1").category_pillar, "narrative");
  assert.equal(e.getArticleById("a1").cited_memos.length, 1);
  assert.equal(e.getArticleById("a2").category_pillar, "world");
  db.close();
});
