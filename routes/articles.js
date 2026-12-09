import express from "express";
import * as articleEngine from "../services/articleEngine.js";

export function createArticleRouter(engine = articleEngine) {
  const {
    getArticles,
    getArticleById,
    createArticle,
    updateArticle,
    deleteArticle,
    citeMemo,
    importLocalPosts,
    publishArticleToGit,
    exportArticleToLocal,
    PILLARS,
  } = engine;
  const router = express.Router();

  /**
   * Helper to map engine errors to semantic HTTP status codes (SSOT)
   */
  function mapErrorStatus(err) {
    const msg = err?.message || "";
    if (msg.includes("not found") || msg.includes("Not found")) return 404;
    if (
      msg.includes("Invalid ") ||
      msg.includes("required") ||
      msg.includes("Invalid slug") ||
      msg.includes("CHECK constraint") ||
      msg.includes("Security Error") ||
      msg.includes("Path traversal") ||
      msg.includes("already in use") ||
      msg.includes("Invalid cite action")
    ) {
      return 400;
    }
    return 500;
  }

  /**
   * GET /api/articles/pillars
   * Return pillar definitions
   */
  router.get("/pillars", (req, res) => {
    res.json({
      code: 200,
      data: PILLARS,
    });
  });

  /**
   * GET /api/articles
   * List articles with filters
   */
  router.get("/", (req, res) => {
    try {
      const {
        pillar = "all",
        status = "all",
        search = "",
        limit = 50,
        offset = 0,
      } = req.query;
      const articles = getArticles({
        pillar,
        status,
        search,
        limit: parseInt(limit, 10) || 50,
        offset: parseInt(offset, 10) || 0,
      });

      res.json({
        code: 200,
        data: articles,
      });
    } catch (err) {
      console.error("[API Articles] GET / error:", err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * POST /api/articles/import-local
   * Scan and import local posts into Pulse Database
   */
  router.post("/import-local", async (req, res) => {
    try {
      const { postsDir } = req.body || {};
      const result = await importLocalPosts(postsDir);
      res.json({
        code: 200,
        data: result,
      });
    } catch (err) {
      console.error("[API Articles] POST /import-local error:", err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * GET /api/articles/:id
   * Retrieve article details including cited memos
   */
  router.get("/:id", (req, res) => {
    try {
      const article = getArticleById(req.params.id);
      if (!article) {
        return res.status(404).json({ code: 404, error: "Article not found" });
      }
      res.json({
        code: 200,
        data: article,
      });
    } catch (err) {
      console.error(`[API Articles] GET /:id error:`, err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * POST /api/articles
   * Create new article draft
   */
  router.post("/", (req, res) => {
    try {
      const {
        title,
        slug,
        category_pillar,
        tags,
        summary,
        content_md,
        status,
        frontmatter,
        format,
        entities,
        topics,
        series,
        author,
        aiCompanion,
        comments,
      } = req.body || {};
      if (typeof title !== "string" || !title.trim()) {
        return res.status(400).json({ code: 400, error: "Title is required" });
      }

      const result = createArticle({
        title,
        slug,
        category_pillar,
        tags,
        summary,
        content_md,
        frontmatter,
        format,
        entities,
        topics,
        series,
        author,
        aiCompanion,
        comments,
        status: status || "draft",
      });

      res.status(201).json({
        code: 201,
        data: result,
      });
    } catch (err) {
      console.error("[API Articles] POST / error:", err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * PUT /api/articles/:id
   * Update article details and content
   */
  router.put("/:id", (req, res) => {
    try {
      const {
        title,
        slug,
        category_pillar,
        tags,
        summary,
        content_md,
        status,
        frontmatter,
        format,
        entities,
        topics,
        series,
        author,
        aiCompanion,
        comments,
      } = req.body || {};
      const result = updateArticle(req.params.id, {
        title,
        slug,
        category_pillar,
        tags,
        summary,
        content_md,
        frontmatter,
        format,
        entities,
        topics,
        series,
        author,
        aiCompanion,
        comments,
        status,
      });

      res.json({
        code: 200,
        data: result,
      });
    } catch (err) {
      console.error(`[API Articles] PUT /:id error:`, err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * DELETE /api/articles/:id
   * Delete an article
   */
  router.delete("/:id", (req, res) => {
    try {
      const success = deleteArticle(req.params.id);
      if (!success) {
        return res.status(404).json({ code: 404, error: "Article not found" });
      }
      res.json({
        code: 200,
        message: "Deleted",
      });
    } catch (err) {
      console.error(`[API Articles] DELETE /:id error:`, err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * POST /api/articles/:id/publish-git
   * Publish / Export article to local blog and commit to Git
   */
  router.post("/:id/export-local", async (req, res) => {
    try {
      res.json({
        code: 200,
        data: await exportArticleToLocal(req.params.id, req.body?.blogPostsDir),
      });
    } catch (err) {
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  router.post("/:id/publish-git", async (req, res) => {
    try {
      const { blogPostsDir } = req.body || {};
      const result = await publishArticleToGit(req.params.id, blogPostsDir);
      res.json({
        code: 200,
        data: result,
      });
    } catch (err) {
      console.error(`[API Articles] POST /:id/publish-git error:`, err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  /**
   * POST /api/articles/:id/cite-memo
   * Bind or unbind a Memo citation
   */
  router.post("/:id/cite-memo", (req, res) => {
    try {
      const { memo_id, action = "add" } = req.body || {};
      if (!memo_id) {
        return res
          .status(400)
          .json({ code: 400, error: "memo_id is required" });
      }

      const result = citeMemo(req.params.id, memo_id, action);
      res.json({
        code: 200,
        data: result,
        success: true,
      });
    } catch (err) {
      console.error(`[API Articles] POST /:id/cite-memo error:`, err);
      const status = mapErrorStatus(err);
      res.status(status).json({ code: status, error: err.message });
    }
  });

  return router;
}
export default createArticleRouter();
