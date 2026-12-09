# Tool Transformer Gateway (工具参数正文双向转换中转网关)

轻量级 OpenAI 兼容的反向代理中转网关，专用于实现：
1. **自动工具注入与强制约束**：在转发给上游模型的请求中自动注入自定义工具（如 `deliver_text_response`），其描述为将输出正文作为工具参数，并将 `tool_choice` 强制锁定为该工具。
2. **正文双向逆转**：收到上游模型响应时，拦截自定义工具调用并解析其参数，将其还原为普通的文本输出（`choices[0].message.content` 或流式 `delta.content`），同时剔除工具包装，使下游调用方无感接收标准文本。
3. **特定消息按规则转换为工具调用**：在请求发送前，根据可扩展规则将特定助手/用户消息自动转换为合法的 `assistant` `tool_calls` 工具调用。
4. **全模态响应支持**：原生完整支持非流式（JSON）与流式（SSE `text/event-stream` 零延迟增量解析）。

---

## 快速启动

### 1. 运行网关

```bash
# 默认监听 3000 端口，上游默认 https://api.openai.com/v1
node tools/tool-transformer-gateway/server.js

# 自定义环境变量启动示例
GATEWAY_PORT=8080 \
UPSTREAM_BASE_URL=https://api.openai.com/v1 \
UPSTREAM_API_KEY=sk-xxxxxx \
CUSTOM_TOOL_NAME=deliver_text_response \
CUSTOM_TOOL_ARG=text \
node tools/tool-transformer-gateway/server.js
```

### 2. 运行集成测试

```bash
node tools/tool-transformer-gateway/test.js
```

---

## 环境变量配置表

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `GATEWAY_PORT` | `3000` | 网关本地监听端口 |
| `GATEWAY_HOST` | `0.0.0.0` | 网关监听绑定地址 |
| `UPSTREAM_BASE_URL` | `https://api.openai.com/v1` | 上游实际模型接口基础路径 |
| `UPSTREAM_API_KEY` | *(空)* | 默认上游 API Key（若客户端请求头未带 Authorization 则使用此项兜底） |
| `CUSTOM_TOOL_NAME` | `deliver_text_response` | 注入的自定义工具名称 |
| `CUSTOM_TOOL_DESC` | `必须调用此工具输出所有正文回复内容...` | 工具描述，约束模型以参数形式输出正文 |
| `CUSTOM_TOOL_ARG` | `text` | 工具接收正文的参数字段名称 |
| `GATEWAY_DEBUG` | `false` | 是否开启请求调试日志 |

---

## 核心转换动线与生命周期

```
Client (Downstream)
       |
       | 1. POST /v1/chat/completions (messages: [ ... ])
       v
+-------------------------------------------------------------+
|                Tool Transformer Gateway                     |
|                                                             |
|  Phase 1: 消息预处理 (transformMessages)                     |
|    - 扫描 messages 中的助手/用户消息                          |
|    - 匹配规则：XML标签 / 前缀指令 / JSON代码块                 |
|    - 转换为标准 assistant tool_calls                        |
|                                                             |
|  Phase 2: 工具注入与锁定 (injectCustomTool)                  |
|    - tools 追加 deliver_text_response                       |
|    - tool_choice 强制锁定为该工具                             |
+-------------------------------------------------------------+
       |
       | 2. 转发请求至上游 LLM
       v
Upstream LLM Provider (OpenAI / DeepSeek / vLLM / etc.)
       |
       | 3. 返回响应 (tool_calls: { name: deliver_text_response, args: { text: "..." } })
       v
+-------------------------------------------------------------+
|                Tool Transformer Gateway                     |
|                                                             |
|  Phase 3: 响应还原 (restoreNonStreaming / transformSSELine)  |
|    - 提取 tool_calls 中 deliver_text_response 的参数内容     |
|    - 非流式：赋值给 message.content，删除 tool_calls，还原 stop |
|    - 流式：零延迟增量解析 JSON 字符串，流式推送 delta.content  |
+-------------------------------------------------------------+
       |
       | 4. 标准普通文本响应 (纯 content，无工具包装痕迹)
       v
Client (Downstream)
```

---

## 规则引擎（助手/用户消息转换为工具调用）

在 `tools/tool-transformer-gateway/rules.js` 中内置了三套典型匹配规则，支持对 `assistant` 和 `user` 角色的消息执行结构化提升：

1. **XML 标签规则 (`xml_tool_call_tag`)**：
   - 匹配形式：`<tool_call name="calculator">{"expression": "2+2"}</tool_call>`
   - 提取外围文本保留至 `content`，内部载荷转化为 `tool_calls`。
2. **前缀指令规则 (`prefix_tool_call`)**：
   - 匹配形式：`[TOOL_CALL:search_orders] {"query": "2026"}`
   - 自动格式化参数并生成标准 `tool_calls` 结构。
3. **Markdown JSON 块规则 (`markdown_json_tool_call`)**：
   - 匹配形式：包含 ````json {"tool": "xxx", "params": {...}} ```` 的代码块。

### 扩展自定义规则

在 `rules.js` 中新增规则对象即可生效：

```javascript
{
  id: 'my_custom_rule',
  name: '我的业务规则',
  roles: ['assistant', 'user'],
  match: (msg) => {
    // 返回匹配对象或 false
    return typeof msg.content === 'string' && msg.content.startsWith('CALL:');
  },
  transform: (msg, matchResult) => {
    return {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: generateCallId(),
        type: 'function',
        function: {
          name: 'target_func',
          arguments: JSON.stringify({ raw: msg.content })
        }
      }]
    };
  }
}
```
