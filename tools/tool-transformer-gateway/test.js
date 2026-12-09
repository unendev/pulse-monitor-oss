import http from 'node:http';
import assert from 'node:assert/strict';
import { createGatewayServer } from './server.js';

// 启动 Mock 上游服务器与网关服务器进行全链路自动化集成测试
async function runTests() {
  console.log('[Test] 开始网关全链路物理验收测试...');

  let lastUpstreamReceivedPayload = null;

  // 1. 创建 Mock 上游 LLM 服务器
  const mockUpstreamServer = http.createServer(async (req, res) => {
    if (req.url.includes('/chat/completions')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
      lastUpstreamReceivedPayload = body;

      if (body.stream) {
        // 模拟上游返回流式 SSE 工具调用响应
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        });

        // 模拟第 1 块：声明工具调用与工具名
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [{
                index: 0,
                id: 'call_mock_1',
                type: 'function',
                function: { name: 'deliver_text_response', arguments: '' }
              }]
            },
            finish_reason: null
          }]
        })}\n\n`);

        // 模拟第 2 块：推送参数开始
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                function: { arguments: '{"text":"你好，' }
              }]
            },
            finish_reason: null
          }]
        })}\n\n`);

        // 模拟第 3 块：推送参数文本正文与换行转义
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                function: { arguments: '我是流式正文！\\n第二行内容"}' }
              }]
            },
            finish_reason: null
          }]
        })}\n\n`);

        // 模拟第 4 块：结束标志 finish_reason: tool_calls
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-stream-1',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {},
            finish_reason: 'tool_calls'
          }]
        })}\n\n`);

        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        // 模拟上游返回非流式工具调用响应
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-nonstream-1',
          object: 'chat.completion',
          created: 1700000000,
          model: 'mock-llm',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_mock_nonstream',
                type: 'function',
                function: {
                  name: 'deliver_text_response',
                  arguments: JSON.stringify({
                    text: '这是上游模型通过工具参数传递的核心正文内容。'
                  })
                }
              }]
            },
            finish_reason: 'tool_calls'
          }]
        }));
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise(resolve => mockUpstreamServer.listen(9876, '127.0.0.1', resolve));
  console.log('[Test] Mock 上游运行在 http://127.0.0.1:9876');

  // 2. 创建并启动待测试的网关服务器
  const gatewayServer = createGatewayServer({
    port: 9877,
    host: '127.0.0.1',
    upstreamBaseUrl: 'http://127.0.0.1:9876',
    debug: false
  });

  await new Promise(resolve => gatewayServer.listen(9877, '127.0.0.1', resolve));
  console.log('[Test] 网关服务运行在 http://127.0.0.1:9877');

  try {
    // 测试 1: 非流式请求与响应还原、消息规则转换、工具注入验证
    console.log('\n[Test 1] 运行非流式综合请求...');
    const nonStreamReqPayload = {
      model: 'test-model',
      stream: false,
      messages: [
        { role: 'system', content: 'You are a test system.' },
        // 规则测试：XML 标签格式
        {
          role: 'assistant',
          content: '请先查询计算器：<tool_call name="calculator">{"expression":"2+2"}</tool_call>'
        },
        // 规则测试：前缀指令格式
        {
          role: 'user',
          content: '[TOOL_CALL:search_database] {"query":"orders_2026"}'
        },
        // 普通用户消息
        { role: 'user', content: '请总结以上信息' }
      ]
    };

    const nonStreamRes = await fetch('http://127.0.0.1:9877/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nonStreamReqPayload)
    });

    assert.equal(nonStreamRes.status, 200, '网关应返回 HTTP 200');
    const nonStreamBody = await nonStreamRes.json();

    // 验证 1.1: 上游接收到的请求是否正确注入了自定义工具与 tool_choice
    assert(lastUpstreamReceivedPayload, '上游应收到请求 payload');
    const injectedTool = lastUpstreamReceivedPayload.tools.find(t => t.function.name === 'deliver_text_response');
    assert(injectedTool, '上游请求中必须包含 deliver_text_response 工具定义');
    assert.deepEqual(lastUpstreamReceivedPayload.tool_choice, {
      type: 'function',
      function: { name: 'deliver_text_response' }
    }, 'tool_choice 必须被强制设定为自定义工具');

    // 验证 1.2: 历史消息规则转换检查
    const transformedMsgs = lastUpstreamReceivedPayload.messages;
    // assistant 消息转换检查
    const msg1 = transformedMsgs[1];
    assert.equal(msg1.role, 'assistant');
    assert.equal(msg1.content, '请先查询计算器：');
    assert.equal(msg1.tool_calls[0].function.name, 'calculator');
    assert.equal(msg1.tool_calls[0].function.arguments, '{"expression":"2+2"}');

    // user 消息前缀规则转换检查
    const msg2 = transformedMsgs[2];
    assert.equal(msg2.role, 'assistant');
    assert.equal(msg2.content, null);
    assert.equal(msg2.tool_calls[0].function.name, 'search_database');
    assert.equal(msg2.tool_calls[0].function.arguments, '{"query":"orders_2026"}');

    // 验证 1.3: 网关返回给客户端的响应，工具调用已被剔除并还原为正文
    assert.equal(nonStreamBody.choices[0].message.content, '这是上游模型通过工具参数传递的核心正文内容。');
    assert.equal(nonStreamBody.choices[0].message.tool_calls, undefined, '响应中不应再暴露自定义 tool_calls');
    assert.equal(nonStreamBody.choices[0].finish_reason, 'stop', 'finish_reason 应由 tool_calls 还原为 stop');
    console.log('[Test 1] 非流式测试 100% 通过！');

    // 测试 2: 流式 SSE 请求与增量还原验证
    console.log('\n[Test 2] 运行流式 SSE 请求...');
    const streamReqPayload = {
      model: 'test-model',
      stream: true,
      messages: [{ role: 'user', content: '测试流式文本还原' }]
    };

    const streamRes = await fetch('http://127.0.0.1:9877/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(streamReqPayload)
    });

    assert.equal(streamRes.status, 200, '流式请求应返回 HTTP 200');
    assert(streamRes.headers.get('content-type').includes('text/event-stream'), '应当是 text/event-stream');

    const streamText = await streamRes.text();
    const streamLines = streamText.split('\n').filter(l => l.startsWith('data:'));

    let accumulatedContent = '';
    let finalFinishReason = null;

    for (const line of streamLines) {
      const dataStr = line.replace('data:', '').trim();
      if (dataStr === '[DONE]') continue;
      const parsed = JSON.parse(dataStr);
      const choice = parsed.choices[0];
      if (choice?.delta?.content) {
        accumulatedContent += choice.delta.content;
      }
      // 确保 delta 中没有泄漏自定义 tool_calls
      if (choice?.delta?.tool_calls) {
        assert.fail('流式 delta 中不应泄漏自定义 tool_calls');
      }
      if (choice?.finish_reason) {
        finalFinishReason = choice.finish_reason;
      }
    }

    assert.equal(accumulatedContent, '你好，我是流式正文！\n第二行内容', '流式还原累积文本应与模型原始传入文本严格一致');
    assert.equal(finalFinishReason, 'stop', '流式终结 finish_reason 应当被修正为 stop');
    console.log('[Test 2] 流式 SSE 测试 100% 通过！');

    console.log('\n[Summary] 所有测试项均已通过，中转网关逻辑确凿闭环！');
  } finally {
    mockUpstreamServer.close();
    gatewayServer.close();
  }
}

runTests().catch(err => {
  console.error('[Test Failed]', err);
  process.exit(1);
});
