import { createMemo, getMemosDB } from "../services/memoEngine.js";

const content = `### 🌊 Nagomi：生成式锦鲤水池动态壁纸 (WebGL / 脊椎IK / 流体动力学)

![Nagomi 锦鲤水池交互动态壁纸](/api/memos/uploads/memo_nagomi_koi_wallpaper.png)

* **开源仓库**：[github.com/msk1039/nagomi](https://github.com/msk1039/nagomi) （作者：Mayank Kadam / \`msk1039\`，账号已 Star 🌟）
* **灵感来源**：Reddit 热门分享（\`u/Valuable-Delivery379\`），B站“Lee哥的游戏开发加油站”解读（“它会给你一点回应”）。

---

#### 💡 核心美学与技术机制
1. **多节骨骼链脊椎 IK（Inverse Kinematics）**：纯数学驱动多节鱼身平滑游动与鱼鳍摆动，摆脱呆板机械的预制动画循环，赋予无机算法极具灵性的有机生命力与随机游弋感。
2. **介质流场与水波涟漪 Shader**：轻量级 WebGL / Canvas 实时流体物理模拟，鼠标划过与点击激发真实水纹折射、睡莲浮动与光影衍射。
3. **极简禅意交互控制台**：
   * **Ambient 模式**：极简全屏沉浸，隐藏所有 UI。
   * **Scatter 惊散**：鼠标与按键扰动池塘，触发鱼群惊散避险行为树。
   * **Rain 雨滴涟漪**：环境落雨动态与池面波纹交叠。
   * **Sound 白噪音**：环境流水与雨声自然声学反馈。

---

#### 📌 Wallpaper Engine 生态与商业化洞察
* **工坊竞品生态**：Steam 创意工坊检索 \`koi\` 虽有 1,300+ 条目，但 97% 以上均为静态二创图片或沉重的 3D 录制视频循环，极度缺乏纯 Web 算力、低功耗且具备高灵性物理互动的标杆作品。
* **商业化定位**：原作者规划走向独立的桌面治愈伴侣（Ambient Companion / Lofi 软件），兼具桌面美学与专注辅助。
* **创新衍生灵感**：该范式（无机算法有机化 + 流体介质反应）可进一步延展至“水墨山水游鱼流场”、“赛博浮游机械生命体”或“桌面常驻生态微景观”。`;

const category = "资源 / 开源项目";
const tags = [
  "#资源/开源项目",
  "#壁纸",
  "#WebGL",
  "#动态壁纸",
  "#生成艺术",
  "※ Nagomi",
  "※ Wallpaper Engine"
];
const images = ["/api/memos/uploads/memo_nagomi_koi_wallpaper.png"];
const sourceRef = {
  source: "conversation_archive",
  conversationId: "6b1270e1-615a-4c1e-9a17-73915eb66edd",
  conversationTitle: "寻找Reddit锦鲤壁纸项目",
  topic: "Nagomi Koi Pond Wallpaper"
};

console.log("[InsertMemo] Creating Nagomi memo...");
const memo = await createMemo({
  content,
  category,
  tags,
  images,
  sourceRef,
  autoTag: false
});

console.log("[InsertMemo] Memo created successfully!");
console.log({
  id: memo.id,
  category: memo.category,
  tags: memo.tags,
  images: memo.images,
  createdAt: memo.createdAt
});
