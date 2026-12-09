import os
import json

steps_dir = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps"
# Let's find all directories in steps_dir
dirs = [d for d in os.listdir(steps_dir) if os.path.isdir(os.path.join(steps_dir, d))]
with open("step_details_out.txt", "w", encoding="utf-8") as out_f:
    def print_to_file(*args, **kwargs):
        print(*args, file=out_f, **kwargs)
    
    print_to_file("Steps directories:", dirs)

    for d in sorted(dirs, key=int):
        step_path = os.path.join(steps_dir, d)
        print_to_file(f"\n--- STEP {d} ---")
        files = os.listdir(step_path)
        print_to_file("Files:", files)
        
        input_path = os.path.join(step_path, "input.json")
        if os.path.exists(input_path):
            with open(input_path, "r", encoding="utf-8") as f:
                print_to_file("INPUT:")
                try:
                    inp = json.load(f)
                    if "toolCall" in inp:
                        tc = inp["toolCall"]
                        print_to_file(f"  Tool: {tc.get('name')}")
                        args = tc.get("argumentsJson")
                        if args:
                            try:
                                parsed_args = json.loads(args)
                                for k, v in parsed_args.items():
                                    if isinstance(v, str) and len(v) > 200:
                                        parsed_args[k] = v[:200] + "..."
                                print_to_file(f"  Args: {parsed_args}")
                            except Exception:
                                print_to_file(f"  Args (raw): {args[:300]}...")
                except Exception as e:
                    print_to_file(f"  Error reading input: {e}")
                    
        output_path = os.path.join(step_path, "output.txt")
        if os.path.exists(output_path):
            with open(output_path, "r", encoding="utf-8") as f:
                lines = f.readlines()
                print_to_file("OUTPUT (first 5 lines):")
                for line in lines[:5]:
                    print_to_file("  ", line.strip())

