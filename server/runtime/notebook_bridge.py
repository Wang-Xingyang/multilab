#!/usr/bin/env python3
"""MultiLab notebook kernel bridge.

Runs on the lab machine next to the Python environment. It owns a standard
Jupyter kernel through jupyter_client/ipykernel and speaks newline-delimited
JSON with the player over stdin/stdout:

  -> {"op":"execute","id":"...","code":"...","limits":{...}}
  -> {"op":"interrupt"}
  -> {"op":"restart","id":"..."}
  -> {"op":"shutdown"}
  -> {"op":"ping","id":"..."}

  <- {"type":"ready"}
  <- {"type":"cell_started","id":"..."}
  <- {"type":"stream","id":"...","name":"stdout","text":"...","truncated":false}
  <- {"type":"display","id":"...","output":{...}}
  <- {"type":"clear_output","id":"..."}
  <- {"type":"execute_input","id":"...","execution_count":1}
  <- {"type":"cell_done","id":"...","status":"ok","execution_count":1,"outputs":[...]}
  <- {"type":"restarted","id":"..."}
  <- {"type":"bridge_error","id":"...","code":"...","message":"..."}
  <- {"type":"shutdown"}
"""

import json
import os
import queue
import signal
import sys
import time
import traceback

DEFAULT_LIMITS = {
    "outputBytes": 256 * 1024,
    "totalBytes": 1024 * 1024,
    "imageBytes": 1536 * 1024,
}


def send(payload):
    try:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def fail(message, code="notebook_kernel_unavailable", request_id=None):
    payload = {"type": "bridge_error", "code": code, "message": str(message)}
    if request_id is not None:
        payload["id"] = request_id
    send(payload)


class BridgeTerminated(Exception):
    """Raised from signal handlers so the finally block shuts the kernel down."""


def kernel_pid(km):
    """Best-effort lookup of the kernel process id across jupyter_client versions."""
    provisioner = getattr(km, "provisioner", None)
    process = getattr(provisioner, "process", None) if provisioner is not None else None
    pid = getattr(process, "pid", None)
    if pid is None:
        kernel = getattr(km, "kernel", None)
        pid = getattr(kernel, "pid", None) if kernel is not None else None
    if isinstance(pid, int) and pid > 0:
        return pid
    return None


try:
    from jupyter_client import KernelManager
    from jupyter_client.kernelspec import KernelSpec, KernelSpecManager
    from queue import Empty
except Exception as exc:  # pragma: no cover - exercised through the player error path
    fail(
        "Python packages ipykernel and jupyter_client are required on the lab "
        f"machine for notebook execution ({exc})"
    )
    sys.exit(1)


class SelectedPythonKernelSpecManager(KernelSpecManager):
    """Always launch the kernel with the bridge's selected interpreter."""

    def __init__(self, python_executable, **kwargs):
        super().__init__(**kwargs)
        self._selected_python = python_executable

    def get_kernel_spec(self, kernel_name):
        return KernelSpec(
            argv=[self._selected_python, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
            display_name="Python 3",
            language="python",
        )

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
except Exception:
    pass


def byte_len(value):
    if isinstance(value, bytes):
        return len(value)
    return len(str(value or "").encode("utf-8"))


def text_of(value):
    if isinstance(value, list):
        return "".join("" if item is None else str(item) for item in value)
    if value is None:
        return ""
    return str(value)


def approx_base64_bytes(value):
    encoded = "".join(text_of(value).split())
    if not encoded:
        return 0
    return (len(encoded) * 3) // 4


class OutputCollector:
    def __init__(self, limits=None):
        raw = limits if isinstance(limits, dict) else {}
        self.output_limit = max(1, int(raw.get("outputBytes", DEFAULT_LIMITS["outputBytes"])))
        self.total_limit = max(1, int(raw.get("totalBytes", DEFAULT_LIMITS["totalBytes"])))
        self.image_limit = max(1, int(raw.get("imageBytes", DEFAULT_LIMITS["imageBytes"])))
        self.remaining = self.total_limit
        self.outputs = []
        self.output_sizes = []
        self.truncated = False

    def _mark(self, output):
        metadata = output.get("metadata")
        if not isinstance(metadata, dict):
            metadata = {}
            output["metadata"] = metadata
        metadata["multilab_truncated"] = True
        self.truncated = True

    def clear(self):
        self.outputs = []
        self.output_sizes = []
        self.remaining = self.total_limit

    def _append(self, output, size):
        self.outputs.append(output)
        self.output_sizes.append(size)
        self.remaining = max(0, self.remaining - size)

    def add_stream(self, name, text):
        if not text:
            return "", False
        last_index = len(self.outputs) - 1
        if last_index >= 0 and self.outputs[last_index].get("output_type") == "stream" \
                and self.outputs[last_index].get("name") == name:
            used = self.output_sizes[last_index]
            room = min(self.output_limit - used, self.remaining)
            chunk = text
            truncated = False
            if byte_len(chunk) > room:
                truncated = True
                if room <= 0:
                    chunk = ""
                else:
                    encoded = chunk.encode("utf-8")
                    chunk = encoded[:room].decode("utf-8", "ignore")
            if chunk:
                existing = text_of(self.outputs[last_index].get("text"))
                self.outputs[last_index]["text"] = existing + chunk
                size = byte_len(chunk)
                self.output_sizes[last_index] += size
                self.remaining = max(0, self.remaining - size)
            if truncated:
                self._mark(self.outputs[last_index])
            return chunk, truncated
        room = min(self.output_limit, self.remaining)
        chunk = text
        truncated = False
        if byte_len(chunk) > room:
            truncated = True
            if room <= 0:
                chunk = ""
            else:
                encoded = chunk.encode("utf-8")
                chunk = encoded[:room].decode("utf-8", "ignore")
        if not chunk and not truncated:
            return "", False
        output = {
            "output_type": "stream",
            "name": name,
            "text": chunk,
            "metadata": {},
        }
        size = byte_len(chunk)
        if truncated:
            self._mark(output)
        self._append(output, size)
        return chunk, truncated

    def add_rich(self, output_type, data, metadata=None, execution_count=None):
        clean_data = {}
        data = data if isinstance(data, dict) else {}
        for mime, value in data.items():
            if not isinstance(mime, str):
                continue
            text = text_of(value)
            if mime.startswith("image/") and mime != "image/svg+xml":
                size = approx_base64_bytes(text)
                if size > self.image_limit or size > self.remaining:
                    self.truncated = True
                    continue
                clean_data[mime] = text
            else:
                size = byte_len(text)
                if size > self.output_limit or size > self.remaining:
                    self.truncated = True
                    continue
                clean_data[mime] = value
        if not clean_data:
            return None
        size = sum(
            approx_base64_bytes(value) if (mime.startswith("image/") and mime != "image/svg+xml")
            else byte_len(text_of(value))
            for mime, value in clean_data.items()
        )
        output = {
            "output_type": output_type,
            "data": clean_data,
            "metadata": metadata if isinstance(metadata, dict) else {},
        }
        if output_type == "execute_result":
            output["execution_count"] = execution_count
        if self.truncated:
            self._mark(output)
        self._append(output, size)
        return output

    def add_error(self, ename, evalue, traceback_lines):
        tb = traceback_lines if isinstance(traceback_lines, list) else []
        text = "\n".join(str(line) for line in tb)
        room = min(self.output_limit, self.remaining)
        truncated = False
        if byte_len(text) > room:
            truncated = True
            text = text.encode("utf-8")[:room].decode("utf-8", "ignore") if room > 0 else ""
        output = {
            "output_type": "error",
            "ename": ename or "Error",
            "evalue": evalue or "",
            "traceback": text.splitlines() if text else [],
            "metadata": {},
        }
        if truncated:
            self._mark(output)
        self._append(output, byte_len(text))
        return output


class Bridge:
    def __init__(self):
        self.km = None
        self.kc = None
        self.kernel_name = os.environ.get("MULTILAB_NOTEBOOK_KERNEL") or ""
        self.python = os.environ.get("MULTILAB_NOTEBOOK_KERNEL_PYTHON") or sys.executable

    def create_kernel_manager(self):
        if self.kernel_name:
            return KernelManager(kernel_name=self.kernel_name)
        return KernelManager(
            kernel_name="python3",
            kernel_spec_manager=SelectedPythonKernelSpecManager(self.python),
        )

    def start_kernel(self):
        if self.km is not None and self.km.is_alive():
            return
        self.shutdown_kernel()
        send({"type": "kernel_status", "status": "starting"})
        km = self.create_kernel_manager()
        km.start_kernel(cwd=os.getcwd())
        kc = km.client()
        kc.start_channels()
        try:
            kc.wait_for_ready(timeout=60)
        except Exception:
            try:
                kc.stop_channels()
            except Exception:
                pass
            try:
                km.shutdown_kernel(now=True)
            except Exception:
                pass
            raise
        self.km = km
        self.kc = kc
        pid = kernel_pid(km)
        if pid is not None:
            send({"type": "kernel_started", "pid": pid})
        send({"type": "kernel_status", "status": "idle"})

    def shutdown_kernel(self):
        km, kc = self.km, self.kc
        self.km = None
        self.kc = None
        if kc is not None:
            try:
                kc.stop_channels()
            except Exception:
                pass
        if km is not None:
            try:
                km.shutdown_kernel(now=True)
            except Exception:
                pass

    def restart_kernel(self):
        send({"type": "kernel_status", "status": "restarting"})
        try:
            self.shutdown_kernel()
            self.start_kernel()
            return True
        except Exception as exc:
            send({"type": "kernel_status", "status": "dead"})
            raise exc

    def execute(self, request, commands):
        cell_id = request.get("id")
        code = request.get("code", "")
        if not isinstance(code, str):
            code = str(code or "")
        limits = request.get("limits") if isinstance(request.get("limits"), dict) else {}
        if self.km is None or not self.km.is_alive():
            self.start_kernel()
        collector = OutputCollector(limits)
        send({"type": "cell_started", "id": cell_id})
        send({"type": "kernel_status", "status": "busy"})
        msg_id = self.kc.execute(code, store_history=True, allow_stdin=False, stop_on_error=True)
        shell_reply = None
        idle_seen = False
        execution_count = None
        interrupted = False
        restart_cmd = None
        while True:
            while True:
                try:
                    cmd = commands.get_nowait()
                except Empty:
                    break
                op = cmd.get("op")
                if op == "interrupt":
                    interrupted = True
                    try:
                        self.km.interrupt_kernel()
                    except Exception:
                        pass
                    send({"type": "interrupt_sent", "id": cell_id})
                elif op in ("shutdown", "_eof"):
                    send({
                        "type": "cell_done",
                        "id": cell_id,
                        "status": "aborted",
                        "execution_count": execution_count,
                        "outputs": collector.outputs,
                        "interrupted": interrupted,
                    })
                    self.shutdown_kernel()
                    send({"type": "shutdown"})
                    return "shutdown"
                elif op == "restart":
                    restart_cmd = cmd
                    break
            if restart_cmd is not None:
                send({
                    "type": "cell_done",
                    "id": cell_id,
                    "status": "aborted",
                    "execution_count": execution_count,
                    "outputs": collector.outputs,
                    "interrupted": interrupted,
                })
                try:
                    self.restart_kernel()
                    send({"type": "restarted", "id": restart_cmd.get("id")})
                except Exception as exc:
                    fail(exc, "notebook_kernel_unavailable", restart_cmd.get("id"))
                return None

            try:
                msg = self.kc.get_iopub_msg(timeout=0.03)
            except Empty:
                msg = None
            except Exception as exc:
                fail(exc, "notebook_kernel_dead", cell_id)
                self.shutdown_kernel()
                return None

            if msg is not None:
                parent_id = (msg.get("parent_header") or {}).get("msg_id")
                if parent_id == msg_id:
                    msg_type = msg.get("msg_type")
                    content = msg.get("content") or {}
                    if msg_type == "status":
                        if content.get("execution_state") == "idle":
                            idle_seen = True
                    elif msg_type == "execute_input":
                        execution_count = content.get("execution_count", execution_count)
                        send({
                            "type": "execute_input",
                            "id": cell_id,
                            "execution_count": execution_count,
                        })
                    elif msg_type == "stream":
                        name = content.get("name") or "stdout"
                        text = text_of(content.get("text"))
                        accepted, truncated = collector.add_stream(name, text)
                        if accepted or truncated:
                            send({
                                "type": "stream",
                                "id": cell_id,
                                "name": name,
                                "text": accepted,
                                "truncated": truncated,
                            })
                    elif msg_type in ("execute_result", "display_data"):
                        data = content.get("data") or {}
                        metadata = content.get("metadata") or {}
                        count = content.get("execution_count", execution_count)
                        if msg_type == "execute_result":
                            execution_count = count if count is not None else execution_count
                        output = collector.add_rich(
                            "execute_result" if msg_type == "execute_result" else "display_data",
                            data,
                            metadata,
                            count,
                        )
                        if output is not None:
                            send({"type": "display", "id": cell_id, "output": output})
                    elif msg_type == "error":
                        output = collector.add_error(
                            content.get("ename"),
                            content.get("evalue"),
                            content.get("traceback"),
                        )
                        send({"type": "display", "id": cell_id, "output": output})
                    elif msg_type == "clear_output":
                        collector.clear()
                        send({"type": "clear_output", "id": cell_id})

            if shell_reply is None and self.kc is not None:
                try:
                    smsg = self.kc.get_shell_msg(timeout=0.01)
                except Empty:
                    smsg = None
                except Exception:
                    smsg = None
                if smsg is not None and (smsg.get("parent_header") or {}).get("msg_id") == msg_id:
                    shell_reply = smsg
                    content = smsg.get("content") or {}
                    if content.get("execution_count") is not None:
                        execution_count = content.get("execution_count")

            if shell_reply is not None and idle_seen:
                break

        reply_content = shell_reply.get("content") or {}
        reply_status = reply_content.get("status", "ok")
        cell_status = "ok" if reply_status == "ok" else "error"
        send({"type": "kernel_status", "status": "idle"})
        send({
            "type": "cell_done",
            "id": cell_id,
            "status": cell_status,
            "execution_count": execution_count,
            "outputs": collector.outputs,
            "interrupted": interrupted,
            "truncated": collector.truncated,
        })
        return None


def stdin_reader(commands):
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except Exception as exc:
            send({
                "type": "bridge_error",
                "code": "invalid_request",
                "message": f"invalid bridge request: {exc}",
            })
            continue
        if isinstance(message, dict):
            commands.put(message)
    commands.put({"op": "_eof"})


def _handle_signal(signum, _frame):
    raise BridgeTerminated(f"received signal {signum}")


def main():
    commands = queue.Queue()
    import threading

    reader = threading.Thread(target=stdin_reader, args=(commands,), daemon=True)
    reader.start()

    bridge = Bridge()
    for sig_name in ("SIGTERM", "SIGHUP", "SIGINT"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_signal)
            except Exception:
                pass
    send({"type": "ready"})
    try:
        while True:
            try:
                command = commands.get(timeout=0.5)
            except Empty:
                if bridge.km is not None and not bridge.km.is_alive():
                    bridge.shutdown_kernel()
                    send({"type": "kernel_status", "status": "dead"})
                continue
            op = command.get("op")
            if op == "execute":
                if bridge.execute(command, commands) == "shutdown":
                    return
            elif op == "interrupt":
                if bridge.km is not None:
                    try:
                        bridge.km.interrupt_kernel()
                    except Exception:
                        pass
                send({"type": "interrupted"})
            elif op == "restart":
                request_id = command.get("id")
                try:
                    bridge.restart_kernel()
                    send({"type": "restarted", "id": request_id})
                except Exception as exc:
                    fail(exc, "notebook_kernel_unavailable", request_id)
                    send({"type": "kernel_status", "status": "dead"})
            elif op == "shutdown" or op == "_eof":
                bridge.shutdown_kernel()
                send({"type": "shutdown"})
                return
            elif op == "ping":
                send({"type": "pong", "id": command.get("id")})
            elif op == "start":
                try:
                    bridge.start_kernel()
                    if command.get("id") is not None:
                        send({"type": "started", "id": command.get("id")})
                except Exception as exc:
                    fail(exc, "notebook_kernel_unavailable", command.get("id"))
                    send({"type": "kernel_status", "status": "dead"})
            else:
                fail(f"unknown bridge command: {op}", "invalid_request", command.get("id"))
    except (KeyboardInterrupt, BridgeTerminated):
        pass
    except Exception as exc:
        fail(f"{exc}\n{traceback.format_exc()}", "notebook_kernel_dead")
    finally:
        for sig_name in ("SIGTERM", "SIGHUP", "SIGINT"):
            sig = getattr(signal, sig_name, None)
            if sig is not None:
                try:
                    signal.signal(sig, signal.SIG_IGN)
                except Exception:
                    pass
        bridge.shutdown_kernel()


if __name__ == "__main__":
    main()
