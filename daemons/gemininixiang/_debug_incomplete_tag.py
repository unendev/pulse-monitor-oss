import sys, os, json, uuid, time, secrets, re
sys.path.insert(0, '.')
from server import ToolCallStreamAdapter

adapter = ToolCallStreamAdapter('test', int(time.time()), 'gemini-3.0-flash', allowed_tools=['read_file', 'get_weather'])

test_input = "<read_file>{'path': '/test'}</read_file"
print('Input:', repr(test_input))
chunks = adapter.process_delta(test_input)
print('PD chunks:', json.dumps(chunks, ensure_ascii=False)[:500])
print('Buffer:', repr(adapter.buffer))
print('Inside:', adapter.is_inside_tool)
flush_chunks = adapter.flush()
print('FL chunks:', json.dumps(flush_chunks, ensure_ascii=False)[:500])
print('Inside after flush:', adapter.is_inside_tool)

has_tool = any('tool_calls' in c.get('choices',[{}])[0].get('delta',{}) for c in chunks)
has_tool = has_tool or any('tool_calls' in c.get('choices',[{}])[0].get('delta',{}) for c in flush_chunks)
print('has_tool:', has_tool)
