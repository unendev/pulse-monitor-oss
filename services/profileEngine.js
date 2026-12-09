import { getMemosDB } from './memoEngine.js';

let initialized = false;

export const DEFAULT_PROFILE_MD = `# ⚡ 第一部分：核心座右铭与认知哲学 (Part I: Guiding Philosophy)

> ### ❝ Simple is the best ❞
> **极简即至美。**  
> 剥离冗余复杂度，留存核心力量。以事实为锚，以交付为尺。

> ### ❝ Think deeper, Ship faster ❞
> **思考的极限速度，决定了认知的边界与交付的质量。**  
> 不做低效冗余的自我感动，以事实为锚，以交付为尺。

> ### ❝ Cultivate, Don't Command ❞
> **顺从 LLM，引导，而不是吩咐。答案是长出来的。**

> ### ❝ 时钟只记录有效时间 ❞
> **拒绝虚浮噪音与表演性忙碌。**  
> 唯有物理落盘的代码、扎实推演的设定与已交付的视听资产，才是真实的推进。

> ### ❝ In the year of our lord 1239 ❞
> **以深时间的宏观尺度审视当下。**  
> 跨越数个世纪的冷峻编年史视野；在历史纵深中锚定沉静与定力。

> ### ❝ Play to Think (琴键是思维的共振腔) ❞
> **琴键是无需言语的最高维沉思。**  
> 当文字与逻辑在颅内产生阻尼，指尖落键之时，杂念静止，直觉在旋律中自行解题。

> ### ❝ She's me ❞
> **投射与本真。**  
> 在虚构创作、深层情感与现实心流的镜象中锚定最真实的自我。

> ### ❝ One mission a day — do what you love (MrBeast) ❞
> **每日单点聚焦，热爱驱动突破。**  
> 每天只锁定一个核心使命全力击穿；唯有全情热爱的创造，才能击溃疲态与阻尼。

---

# 👤 第二部分：个人画像与生活实录 (Part II: Personal Persona & Life Record)

> [!IMPORTANT]
> **画像定位契约**：严格听从人类指令沉淀一手画像。“叫记什么就记什么”，直击真实痛点与生活铁律，拒绝编造虚词。
> **真理来源**：Android 手机美团外卖历史订单（ADB 物理真机对账）+ 真实口感反馈与消化生理实录。

### ⚠️ 外卖铁律：严禁健忘，远离拉肚子与虚假口感
- **核心教训**：外卖极易遗忘、不长教训。若不白纸黑字记入底册，过两三天又会因贪图省事再次踩坑。
- **总体反馈**：现在的外卖口感与宣传图天差地别；且重油重辣高盐极易诱发急性拉肚子，剥夺精力，彻底击碎深度工作与思考心流。
- **执行守则**：外卖全面降级为高风险物理雷区；日常饮食转向简单、清淡、卫生可控的食物。

---

### 🚫 外卖避雷黑榜 (Big雷清单 · 坚决不再碰)

| 订单时间与商家 | 品类 / 套餐 | 实测真实反馈与避雷理由 | 避雷等级 |
| :--- | :--- | :--- | :--- |
| **2026-10-28 12:10**<br>肯德基宅急送 (景德镇广场南路店) | **特大号鸡腿桶 (天府椒麻风味 6只装 ¥36.9)** | **【严重差评·大雷】** 大鸡腿完全没有小鸡腿的风味。肉块太厚，中间的肉一咬下去有种很冲的“原始风味”（肉腥、大酸大膻），难以下咽；而且吃完剧烈拉稀拉肚子。 | 🛑 绝对拉黑 (大雷) |
| **2026-10-28 18:34**<br>郑财·沙县小吃 (景德镇店) | **DIY套餐丨蒸饺 + 拌面 (¥20.8)** | **【勉强及格·口感不行】**<br>• **蒸饺**：勉勉强强、马马虎虎，算能吃但口感一般。<br>• **拌面**：原本以为是很细、入味爽滑的拌面，结果端上来像拉面馆的刀削面/水面，口感水烂，吃不出风味。 | ⚠️ 勉强及格 / 口感差 |
| **2026-10-20 ~ 2026-10-21**<br>郑财·沙县小吃 (景德镇店) | DIY套餐 / 单选 (¥12 ~ ¥19) | 连续点易腻；拌面水质感重；蒸饺马马虎虎。 | ⚠️ 慎点 / 易腻 |

---

### ✅ 外卖红榜与安全白名单 (实测体验尚可 / 真香小食)

| 订单时间与商家 | 品类 / 套餐 | 真实口感体验与评价 | 推荐建议 |
| :--- | :--- | :--- | :--- |
| **2026-10-24 13:28**<br>肯德基宅急送 (景德镇广场南路店) | **4味小食拼盘 (¥34.0)** | **【实测真香·好吃】** 还是小的好吃！小的烤翅、小鸡腿肉质入味均匀，没有大鸡腿那种恶心刺鼻的原始肉腥膻味。 | 🍗 肯德基唯一优选：小烤翅 / 小鸡腿 / 4味小食拼盘 |
| **历史常点**<br>郑财·沙县小吃 (景德镇店) | **馄饨 / 扁肉** | **【比一般强一点】** 沙县里馄饨还可以，汤水温和适口，比水烂的拌面和一般的蒸饺好很多。 | 🥣 沙县优选：馄饨/扁肉 |
| **2026-10-13 & 2026-09-27**<br>袁小饺 (戴家弄店) | 鲜肉/现包饺子 (¥14.66 ~ ¥29.66) | **【还行】** 传统水煮面点，整体体验还行，对肠胃温和负担小。 | 🥟 饺子馄饨类温和备选 |

---

### 🛡️ 安全饱腹过渡区 (口感一般/不好吃，但至少不吃坏肚子)

| 订单时间与商家 | 品类 / 套餐 | 真实口感体验与评价 | 存在价值 |
| :--- | :--- | :--- | :--- |
| **2026-10-26 18:39**<br>高兴小吃 (鸡蛋饼•梅花蛋糕) | 现做鸡蛋饼 + 热狗 + 里脊肉 + 火鸡面 + 豆浆 (¥16.7) | **【一般般】** 现做鸡蛋饼口感很一般，但热乎，最关键是**至少不会吃坏肚子**。 | 🥞 应急安全饱腹（不拉肚子） |
| **2026-10-26 12:47**<br>山东杂粮煎饼果子·五谷杂粮 (浙江路店) | 煎饼 + 鸡蛋 + 脆皮 + 生菜 + 鸡柳 + 火腿 (¥15.4) | **【不好吃/已遗忘】** 同一天中午吃的杂粮饼，味道不好吃甚至都快忘了，但**至少不会吃坏肚子**。 | 🌯 应急安全饱腹（不拉肚子） |

> [!TIP]
> **2026-10-26 同日双饼复盘**：当天中午吃了山东杂粮煎饼，下午/晚上吃了高兴小吃鸡蛋饼。虽然口感都不太行（一个不好吃一个一般般），但在安全性上坚守了底线——**零腹泻、不坏肚子**，属于牺牲口感换取肠胃安全的保底选项。

---

### 📋 个人画像备忘规则 (User Persona & Dietary Notes)
1. **禽肉口感偏好**：坚决排斥肉块过厚、无法充分入味且咬下去有“大酸大膻/肉腥原始味”的大鸡腿；偏好小体量、烤透且入味均匀的小烤翅、小鸡腿和小食拼盘。
2. **面点与汤水偏好**：沙县馄饨/扁肉“比一般强一点”；袁小饺“还行”；排斥像拉面馆刀削面那样水烂寡淡、吃不出风味的厚拌面。
3. **饱腹安全底线**：口感不好吃或一般般（如现做杂粮煎饼、鸡蛋饼）可以接受，核心前提是**绝对不能吃坏肚子**；重油重辣大肉块直接封杀。
4. **品类物理规律与外卖通胀**：
   - 线下堂食（如普洱大学时期）有真实镬气、新鲜食材与足秤分量，少有离谱翻车；
   - 现代外卖平台普遍存在“精修图极尽豪华，到手分量少得可怜、风味怪异”的虚浮剪刀差；
   - 翻车往往源于**品类物理结构缺陷**（如冷冻厚大鸡腿外卖极易腥柴腐败，而现场烫煮的麻辣烫、小食烤翅、传统水煮饺下限更稳）。
5. **实盘跟踪 (2026-10-29 午餐)**：杨国福麻辣烫 · 经典草本骨汤（清汤规格），待餐后检验实际口感与饱腹表现。

---

### 🧭 核心航道 (Focus Areas)
- [x] **硬核工程与系统法医**：深入底层内核、时序并发与内存锁，消灭微顿挫与系统盲区
- [x] **AI 赋能与认知杠杆**：用顶级大模型作为多维外脑，构建高密度执行流水线与知识图谱
- [x] **独立商业与破局出海**：探索可持续的自运转商业资产，寻找高信噪比蓝海
- [ ] **严肃叙事与数字花园**：沉淀个人深度长卷，守护数字主权与思想资产

---

### 🛠️ 数字工作流与工具箱 (Stack & Philosophy)
- **底座中枢**：Pulse Monitor 本地优先、端侧离线、毫秒级响应
- **工程铁律**：拒绝单步贴膏药，制度与门禁先行；拒绝口头完成，以可检验的交付闭环为准。

---

### 📬 外部节点与档案 (Nodes)
- **博客**：[helpfulcraft.github.io](https://helpfulcraft.github.io)
- **身份定位**：系统架构师 · 独立创作者 · 极客探索者
`;

export function initProfileSchema() {
  if (initialized) return;
  const db = getMemosDB();

  db.exec(`
    CREATE TABLE IF NOT EXISTS home_profile (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '渥奇 (Ogee)',
      motto TEXT NOT NULL DEFAULT 'Simple is the best',
      bio TEXT DEFAULT '个人认知中枢 · 数字主权 · 极客工作台',
      avatar TEXT DEFAULT '⚡',
      content_md TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  // Ensure default seed exists
  const existing = db.prepare('SELECT id FROM home_profile WHERE id = ?').get('main');
  if (!existing) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO home_profile (id, name, motto, bio, avatar, content_md, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('main', '渥奇 (Ogee)', 'Simple is the best', '个人认知中枢 · 数字主权 · 极客工作台', '⚡', DEFAULT_PROFILE_MD, now);
  }

  initialized = true;
}

export function getProfile() {
  initProfileSchema();
  const db = getMemosDB();
  let row = db.prepare('SELECT * FROM home_profile WHERE id = ?').get('main');
  if (!row) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO home_profile (id, name, motto, bio, avatar, content_md, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('main', '渥奇 (Ogee)', 'Think faster', '个人认知中枢 · 数字主权 · 极客工作台', '⚡', DEFAULT_PROFILE_MD, now);
    row = db.prepare('SELECT * FROM home_profile WHERE id = ?').get('main');
  }
  return row;
}

export function updateProfile(fields = {}) {
  initProfileSchema();
  const db = getMemosDB();
  const current = getProfile();

  const name = typeof fields.name === 'string' ? fields.name.trim() : current.name;
  const motto = typeof fields.motto === 'string' ? fields.motto.trim() : current.motto;
  const bio = typeof fields.bio === 'string' ? fields.bio.trim() : current.bio;
  const avatar = typeof fields.avatar === 'string' ? fields.avatar.trim() : current.avatar;
  const content_md = typeof fields.content_md === 'string' ? fields.content_md : current.content_md;
  const updated_at = new Date().toISOString();

  db.prepare(`
    UPDATE home_profile
    SET name = ?, motto = ?, bio = ?, avatar = ?, content_md = ?, updated_at = ?
    WHERE id = 'main'
  `).run(name, motto, bio, avatar, content_md, updated_at);

  return getProfile();
}

export function resetProfile() {
  initProfileSchema();
  const db = getMemosDB();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE home_profile
    SET name = '渥奇 (Ogee)', motto = 'Think faster', bio = '个人认知中枢 · 数字主权 · 极客工作台', avatar = '⚡', content_md = ?, updated_at = ?
    WHERE id = 'main'
  `).run(DEFAULT_PROFILE_MD, now);
  return getProfile();
}
