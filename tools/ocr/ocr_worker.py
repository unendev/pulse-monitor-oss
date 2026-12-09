#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
本地高精度轻量级 OCR 工具脚本
使用 RapidOCR (ONNXRuntime) 进行图片文本识别，输出格式化 JSON。
零 Token 开销，纯 CPU 本地推理。
"""
import sys
import os
import json

# 限制底层推理线程池规模，避免单次后台识图占满多核 CPU
for _env_key, _env_val in (
    ("OMP_NUM_THREADS", "2"),
    ("MKL_NUM_THREADS", "2"),
    ("OPENBLAS_NUM_THREADS", "2"),
    ("NUMEXPR_NUM_THREADS", "2"),
):
    os.environ.setdefault(_env_key, _env_val)

# Windows 下强制降权为 BELOW_NORMAL_PRIORITY_CLASS，保障前台交互零抢占
if sys.platform == 'win32':
    try:
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(
            ctypes.windll.kernel32.GetCurrentProcess(),
            0x00004000
        )
    except Exception:
        pass

# 强制 UTF-8 标准输出
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

def run_ocr(image_path):
    if not os.path.exists(image_path):
        return {"success": False, "error": f"Image file not found: {image_path}"}

    try:
        from PIL import Image
        import tempfile
        from rapidocr_onnxruntime import RapidOCR

        target_path = image_path
        tmp_file = None

        # 如果图片分辨率过大（如手机长截屏），等比例缩小最大边至 1500px，大幅提升 CPU 推理速度
        try:
            with Image.open(image_path) as img:
                w, h = img.size
                max_side = max(w, h)
                if max_side > 1600:
                    ratio = 1600.0 / max_side
                    new_w, new_h = int(w * ratio), int(h * ratio)
                    resized = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
                    tmp_file = tempfile.NamedTemporaryFile(suffix='.jpg', delete=False)
                    resized.convert('RGB').save(tmp_file.name, quality=90)
                    tmp_file.close()
                    target_path = tmp_file.name
        except Exception as img_err:
            pass

        try:
            engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
        except TypeError:
            engine = RapidOCR()
        result, elapse = engine(target_path)

        if tmp_file and os.path.exists(tmp_file.name):
            try:
                os.remove(tmp_file.name)
            except Exception:
                pass

        lines = []
        if result:
            for item in result:
                # item: [box, text, score]
                box, text, score = item[0], item[1], item[2]
                lines.append({
                    "text": text.strip(),
                    "score": round(float(score), 3),
                    "box": box
                })

        full_text = "\n".join([line["text"] for line in lines if line["text"]])
        return {
            "success": True,
            "lineCount": len(lines),
            "elapseSec": round(float(elapse) if isinstance(elapse, (int, float)) else 0, 3),
            "fullText": full_text,
            "lines": lines
        }
    except Exception as e:
        return {"success": False, "error": str(e)}

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "Usage: python ocr_worker.py <image_path>"}, ensure_ascii=False))
        sys.exit(1)

    image_path = sys.argv[1]
    res = run_ocr(image_path)
    print(json.dumps(res, ensure_ascii=False))
