import http from 'node:http';
import { defaultConfig } from './config.js';
import { transformMessages } from './rules.js';
import { transformSSELine } from './stream-extractor.js';

/**
 * 注入自定义工具并强制设定 tool_choice
 */
export function injectCustomTool(payload, customTool) {
  const toolDefinition = {
    type: 'function',
    function: {
      name: customTool.name,
      description: customTool.description,
      parameters: {
        type: 'object',
        properties: {
          [customTool.paramName]: {
            type: 'string',
            description: customTool.paramDesc
          }
        },
        required: [customTool.paramName]
      }
    }
  };

  const tools = Array.isArray(payload.tools) ? [...payload.tools] : [];
  const existingIdx = tools.findIndex(t => t.type === 'function' && t.function?.name === customTool.name);
  if (existingIdx >= 0) {
    tools[existingIdx] = toolDefinition;
  } else {
    tools.push(toolDefinition);
  }
  payload.tools = tools;

  // 强制设定 tool_choice 为自定义工具
  payload.tool_choice = {
    type: 'function',
    function: { name: customTool.name }
  };

  return payload;
}

/**
 * 还原非流式响应：将自定义工具调用的参数还原为普通文本 content
 */
export function restoreNonStreamingResponse(responseJson, customTool) {
  if (!responseJson?.choices || !Array.isArray(responseJson.choices)) {
    return responseJson;
  }

  for (const choice of responseJson.choices) {
    const msg = choice.message;
    if (!msg || !Array.isArray(msg.tool_calls)) continue;

    const targetIdx = msg.tool_calls.findIndex(c => c.function?.name === customTool.name);
    if (targetIdx >= 0) {
      const targetCall = msg.tool_calls[targetIdx];
      let extractedText = '';

      try {
        const parsed = JSON.parse(targetCall.function?.arguments || '{}');
        extractedText = parsed[customTool.paramName] ?? parsed.text ?? parsed.content ?? '';
      } catch {
        const match = targetCall.function?.arguments?.match(/"(?:text|content)"\s*:\s*"((?:[^"\\]|\\.)*)"/s);
        if (match) {
          try {
            extractedText = JSON.parse(`"${match[1]}"`);
          } catch {
            extractedText = match[1];
          }
        } else {
          extractedText = targetCall.function?.arguments || '';
        }
      }

      msg.content = extractedText;
      msg.tool_calls.splice(targetIdx, 1);

      if (msg.tool_calls.length === 0) {
        delete msg.tool_calls;
        if (choice.finish_reason === 'tool_calls') {
          choice.finish_reason = 'stop';
        }
      }
    }
  }

  return responseJson;
}

/**
 * 创建中转网关 HTTP 服务器
 */
export function createGatewayServer(customOptions = {}) {
  const config = { ...defaultConfig, ...customOptions };

  const server = http.createServer(async (req, res) => {
    // 跨域 CORS 支持
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 健康检查端点
    if (req.url === '/health' || req.url === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'tool-transformer-gateway',
        customTool: config.customTool.name
      }));
      return;
    }

    // 仅针对 chat completions 核心路径进行拦截转换，其余路径透明转发
    const isChatPath = req.url.includes('/chat/completions');

    if (!isChatPath) {
      // 透明转发其他端点 (如 /v1/models)
      await forwardTransparently(req, res, config);
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Only POST is supported for chat completions' } }));
      return;
    }

    try {
      // 1. 读取请求体
      const rawBody = await readRequestBody(req);
      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Invalid JSON body: ${e.message}` } }));
        return;
      }

      // 2. 消息预处理：将特定的助手/用户消息根据规则转换为工具调用
      if (Array.isArray(payload.messages)) {
        payload.messages = transformMessages(payload.messages, config.customRules || []);
      }

      // 3. 注入自定义工具并强制设定 tool_choice
      injectCustomTool(payload, config.customTool);

      const isStream = Boolean(payload.stream);

      // 4. 构建转发请求头与目标 URL
      const targetUrl = `${config.upstreamBaseUrl}${req.url}`;
      const forwardHeaders = {
        'content-type': 'application/json',
        'accept': isStream ? 'text/event-stream' : 'application/json'
      };

      // 透传客户端的 Authorization，若客户端无则兜底使用网关配置的 upstreamApiKey
      const authHeader = req.headers['authorization'] || (config.upstreamApiKey ? `Bearer ${config.upstreamApiKey}` : null);
      if (authHeader) {
        forwardHeaders['authorization'] = authHeader;
      }

      if (config.debug) {
        console.log(`[Gateway] -> ${targetUrl} (stream: ${isStream})`);
        console.log(`[Gateway] Payload messages count: ${payload.messages?.length}, tool_choice: ${JSON.stringify(payload.tool_choice)}`);
      }

      // 5. 向上游发起请求
      const upstreamResponse = await fetch(targetUrl, {
        method: 'POST',
        headers: forwardHeaders,
        body: JSON.stringify(payload)
      });

      // 透传非 200 响应
      if (!upstreamResponse.ok) {
        const errorText = await upstreamResponse.text();
        res.writeHead(upstreamResponse.status, {
          'Content-Type': upstreamResponse.headers.get('content-type') || 'application/json'
        });
        res.end(errorText);
        return;
      }

      // 6. 响应处理：区分流式与非流式
      const isEventStream = isStream || upstreamResponse.headers.get('content-type')?.includes('text/event-stream');

      if (isEventStream) {
        // 流式响应处理
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });

        const reader = upstreamResponse.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let lineBuffer = '';
        const extractorStateMap = new Map();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          lineBuffer += decoder.decode(value, { stream: true });
          const lines = lineBuffer.split(/\r?\n/);
          // 保留最后未闭合的部分在 buffer 中
          lineBuffer = lines.pop() || '';

          for (const line of lines) {
            if (line.trim() === '') {
              res.write('\n');
              continue;
            }

            const transformedLine = transformSSELine(
              line,
              config.customTool.name,
              config.customTool.paramName,
              extractorStateMap
            );

            res.write(`${transformedLine}\n`);
          }
        }

        // 处理残余末尾行
        if (lineBuffer.trim() !== '') {
          const transformedLine = transformSSELine(
            lineBuffer,
            config.customTool.name,
            config.customTool.paramName,
            extractorStateMap
          );
          res.write(`${transformedLine}\n`);
        }

        res.end();
      } else {
        // 非流式响应处理
        const responseJson = await upstreamResponse.json();
        const restoredJson = restoreNonStreamingResponse(responseJson, config.customTool);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(restoredJson));
      }
    } catch (err) {
      console.error('[Gateway] Forwarding Error:', err);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Gateway forwarding failed: ${err.message}` } }));
      }
    }
  });

  return server;
}

/**
 * 读取请求体 Buffer
 */
function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

/**
 * 透明转发其他端点
 */
async function forwardTransparently(req, res, config) {
  try {
    const targetUrl = `${config.upstreamBaseUrl}${req.url}`;
    const rawBody = (req.method === 'POST' || req.method === 'PUT') ? await readRequestBody(req) : undefined;

    const headers = { ...req.headers };
    delete headers.host;
    delete headers['content-length'];

    if (config.upstreamApiKey && !headers['authorization']) {
      headers['authorization'] = `Bearer ${config.upstreamApiKey}`;
    }

    const resp = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: rawBody
    });

    res.writeHead(resp.status, Object.fromEntries(resp.headers.entries()));
    const bodyBuffer = await resp.arrayBuffer();
    res.end(Buffer.from(bodyBuffer));
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Transparent forward failed: ${err.message}` } }));
  }
}

// 若直接运行此脚本，启动监听服务
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const server = createGatewayServer();
  server.listen(defaultConfig.port, defaultConfig.host, () => {
    console.log(`[Tool Gateway] 启动就绪: http://${defaultConfig.host}:${defaultConfig.port}`);
    console.log(`[Tool Gateway] 上游地址: ${defaultConfig.upstreamBaseUrl}`);
    console.log(`[Tool Gateway] 注入工具: ${defaultConfig.customTool.name} (参数: ${defaultConfig.customTool.paramName})`);
  });
}
