import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
const exec = promisify(execFile);

export function createArticleBlogSync({
  getDB,
  initArticleSchema,
  getArticleById,
  createArticle,
  updateArticle,
  parseFrontMatter,
  generateFrontMatterMarkdown,
  DEFAULT_BLOG_POSTS_DIR,
  SLUG_REGEX,
}) {
  function safePath(root, target) {
    const base = fs.realpathSync(root);
    const absolute = path.resolve(target);
    if (!absolute.startsWith(base + path.sep))
      throw new Error("Security Error: Path traversal");
    let cursor = absolute;
    while (cursor !== base) {
      if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink())
        throw new Error("Security Error: symlink");
      cursor = path.dirname(cursor);
    }
    return absolute;
  }
  async function importLocalPosts(postsDir = DEFAULT_BLOG_POSTS_DIR) {
    initArticleSchema();
    const items = [];
    let skippedCount = 0;
    const files = fs
      .readdirSync(postsDir)
      .filter((f) => /\.(md|markdown)$/.test(f));
    for (const file of files) {
      try {
        const { fields, body } = parseFrontMatter(
          fs.readFileSync(
            safePath(postsDir, path.join(postsDir, file)),
            "utf8",
          ),
        );
        const slug = file
          .replace(/\.(md|markdown)$/, "")
          .replace(/^\d{4}-\d{2}-\d{2}-/, "");
        const existing = getDB()
          .prepare("SELECT id FROM articles WHERE slug = ?")
          .get(slug);
        const data = {
          title: fields.title || slug,
          slug,
          category_pillar: fields.pillar || "engineering",
          tags: fields.tags || [],
          summary: fields.description || "",
          content_md: body,
          frontmatter: fields,
        };
        const result = existing
          ? updateArticle(existing.id, data)
          : createArticle({ ...data, status: "draft" });
        items.push({ ...result, action: existing ? "updated" : "imported" });
      } catch (err) {
        skippedCount++;
        items.push({ file, error: err.message });
      }
    }
    return {
      importedCount: files.length - skippedCount,
      skippedCount,
      prunedCount: 0,
      total: files.length,
      items,
    };
  }
  async function exportArticleToLocal(id, postsDir = DEFAULT_BLOG_POSTS_DIR) {
    const article = getArticleById(id);
    if (!article) throw new Error("Article not found: " + id);
    if (!SLUG_REGEX.test(article.slug)) throw new Error("Invalid slug");
    fs.mkdirSync(postsDir, { recursive: true });
    const candidates = fs
      .readdirSync(postsDir)
      .filter(
        (file) =>
          file === article.slug + ".md" ||
          file === article.slug + ".markdown" ||
          new RegExp(
            "^\\d{4}-\\d{2}-\\d{2}-" + article.slug + "\\.(md|markdown)$",
          ).test(file),
      );
    if (candidates.length > 1)
      throw new Error("Invalid export: ambiguous existing filenames");
    const targetFile = safePath(
      postsDir,
      path.join(postsDir, candidates[0] || article.slug + ".md"),
    );
    const fields = fs.existsSync(targetFile)
      ? parseFrontMatter(fs.readFileSync(targetFile, "utf8")).fields
      : {};
    const markdown = generateFrontMatterMarkdown({
      ...fields,
      ...article.frontmatter,
      title: article.title,
      tags: article.tags,
      pillar: article.category_pillar,
      description: article.summary,
      pubDate:
        article.frontmatter.pubDate ||
        article.frontmatter.date ||
        fields.pubDate ||
        fields.date ||
        article.published_at ||
        article.created_at,
      content: article.content_md,
    });
    fs.writeFileSync(targetFile, markdown, "utf8");
    return {
      targetFile,
      gitStatus: "file_written_only",
      status: article.status,
      published_at: article.published_at,
      git_synced_at: article.git_synced_at,
    };
  }
  async function publishArticleToGit(id, postsDir = DEFAULT_BLOG_POSTS_DIR) {
    const selected = getArticleById(id);
    if (!selected) throw new Error("Article not found: " + id);
    const preflight = await exec(
      "git",
      ["diff", "--cached", "--name-only", "--", postsDir],
      { cwd: postsDir },
    );
    if (
      preflight.stdout.split(/\r?\n/).some((file) => {
        const name = path.basename(file);
        return (
          name === selected.slug + ".md" ||
          name === selected.slug + ".markdown" ||
          name.endsWith("-" + selected.slug + ".md") ||
          name.endsWith("-" + selected.slug + ".markdown")
        );
      })
    )
      throw new Error(
        "Selected article has staged changes; commit them separately first",
      );
    const result = await exportArticleToLocal(id, postsDir);
    const { stdout } = await exec("git", ["rev-parse", "--show-toplevel"], {
      cwd: postsDir,
    });
    const root = stdout.trim();
    const article = getArticleById(id);
    if (
      /!\[|<img\b/i.test(
        article.content_md.replace(
          /!\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+[^)]*)?\)/g,
          "",
        ),
      )
    ) {
      throw new Error(
        "Invalid image syntax: use inline Markdown images for local Git export",
      );
    }
    const files = [safePath(root, result.targetFile)];
    for (const match of article.content_md.matchAll(
      /!\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+[^)]*)?\)/g,
    )) {
      const url = match[1];
      if (/^https?:/.test(url)) continue;
      if (!url.startsWith("/images/posts/" + article.slug + "/"))
        throw new Error("Security Error: image outside article directory");
      const assetRoot = path.join(
        root,
        "public",
        "images",
        "posts",
        article.slug,
      );
      const asset = path.resolve(root, "public", "." + decodeURIComponent(url));
      if (!asset.startsWith(assetRoot + path.sep))
        throw new Error("Security Error: image traversal");
      files.push(safePath(root, asset));
    }
    // Refuse pre-staged article changes: committing them would destroy the user's staged/worktree distinction.
    const relative = [...new Set(files)].map((file) =>
      path.relative(root, file).split(path.sep).join("/"),
    );
    const staged = await exec(
      "git",
      ["diff", "--cached", "--name-only", "--", ...relative],
      { cwd: root },
    );
    if (staged.stdout.trim())
      throw new Error(
        "Selected article has staged changes; commit them separately first",
      );
    const changes = await exec(
      "git",
      ["status", "--porcelain", "--", ...relative],
      { cwd: root },
    );
    if (changes.stdout.trim()) {
      await exec("git", ["add", "--", ...relative], { cwd: root });
      try {
        await exec(
          "git",
          [
            "commit",
            "--only",
            "-m",
            "docs(blog): update " + article.slug,
            "--",
            ...relative,
          ],
          { cwd: root },
        );
      } catch (err) {
        await exec("git", ["reset", "--", ...relative], { cwd: root });
        throw err;
      }
    }
    const now = new Date().toISOString();
    getDB()
      .prepare("UPDATE articles SET git_synced_at = ? WHERE id = ?")
      .run(now, id);
    return {
      ...result,
      gitStatus: changes.stdout.trim()
        ? "git_committed"
        : "git_already_up_to_date",
      git_synced_at: now,
      deployed: false,
    };
  }
  return { importLocalPosts, exportArticleToLocal, publishArticleToGit };
}
