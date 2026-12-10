"""Local PDF2zh 4.1.8 launcher. No timer or server process before first use."""
import argparse
import json
import os
import re
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace


class IdleGate:
    """Serialize stop/admission; activity includes streaming and async work."""
    def __init__(self, idle, clock=time.monotonic):
        self.lock = threading.RLock()
        self.clock, self.idle = clock, idle
        self.last, self.leases, self.inflight = clock(), {}, 0
        self.closing = False

    def enter(self):
        with self.lock:
            if self.closing:
                return False
            self.inflight += 1
            self.last = self.clock()
            return True

    def leave(self):
        with self.lock:
            self.inflight -= 1
            self.last = self.clock()

    def lease(self, key, action):
        with self.lock:
            if self.closing:
                return False
            if action == 'release':
                self.leases.pop(key, None)
            else:
                self.leases[key] = self.clock() + 100
            self.last = self.clock()
            return True

    def ready_to_stop(self, jobs):
        with self.lock:
            now = self.clock()
            self.leases = {k: t for k, t in self.leases.items() if t > now}
            try:
                active = any(t.get('active') is not False for t in jobs())
            except Exception:
                active = True  # Unknown task state must never stop a translation.
            if active or self.inflight or self.leases:
                self.last = now
                return False
            if now - self.last >= self.idle:
                self.closing = True
                return True
            return False

    def middleware(self, app):
        from werkzeug.wsgi import ClosingIterator
        def wrapped(env, respond):
            path = env.get('PATH_INFO', '')
            relevant = env.get('REQUEST_METHOD') == 'POST' or path.startswith('/translatedFile/')
            if not relevant:
                return app(env, respond)
            if not self.enter():
                respond('503 Service Unavailable', [('Content-Type', 'text/plain')])
                return [b'Local server is going idle']
            try:
                return ClosingIterator(app(env, respond), self.leave)
            except BaseException:
                self.leave()
                raise
        return wrapped


def serve(port, idle, uv):
    # No interactive update questions, and no PDFs, credentials or upstream
    # debug output saved by this launcher. The official engine still handles
    # its normal files and configuration.
    os.chdir(Path(__file__).resolve().parent)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    os.environ['PATH'] = str(Path(uv).resolve().parent) + os.pathsep + os.environ.get('PATH', '')
    os.environ['PYTHONIOENCODING'] = 'utf-8'
    sys.stdin = open(os.devnull, 'r')
    sys.stdout = sys.stderr = open(os.devnull, 'w', encoding='utf-8')
    import server
    from flask import request, jsonify
    from werkzeug.serving import make_server
    from utils.task_manager import task_manager
    from werkzeug.exceptions import BadRequest
    # The upstream module's CLI parser runs only when __main__. These are the
    # args used by its application (no remote bind, auto-update or winexe).
    server.args = SimpleNamespace(host='127.0.0.1', port=port, enable_venv=True,
        env_tool='uv', enable_mirror=False, mirror_source=None, skip_install=False,
        enable_winexe=False, winexe_path='', winexe_attach_console=False,
        check_update=False, update_source='github', debug=False)
    server.prepare_path()
    backend = server.PDFTranslator(server.args)
    app = backend.app
    gate = IdleGate(idle)
    old_health = app.view_functions['health']

    def health():
        response = app.make_response(old_health())
        response.headers['X-PDF2zh-OnDemand'] = '1'
        return response
    app.view_functions['health'] = health

    @app.post('/_pdf2zh_local/lease')
    def lease():
        # Browsers cannot submit a simple cross-site POST with this header.
        if request.headers.get('X-PDF2zh-Local') != '1' or not request.is_json:
            return '', 403
        if request.content_length is None or request.content_length > 512:
            return '', 413
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or not re.fullmatch(r'[a-f0-9-]{36}', str(data.get('id',''))) or data.get('action') not in ('acquire', 'renew', 'release'):
            raise BadRequest()
        return ('', 204) if gate.lease(data['id'],data['action']) else ('', 503)

    app.wsgi_app = gate.middleware(app.wsgi_app)
    httpd = make_server('127.0.0.1', port, app, threaded=True,
                        request_handler=server._QuietAccessHandler)
    def watch():
        while True:
            time.sleep(min(1, idle / 4))
            if gate.ready_to_stop(task_manager.get_active_tasks_list):
                httpd.shutdown()
                break
    threading.Thread(target=watch, name='pdf2zh-idle', daemon=True).start()
    try:
        httpd.serve_forever(poll_interval=0.2)
    finally:
        httpd.server_close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--idle', type=int, default=300)
    parser.add_argument('--uv', required=True)
    a = parser.parse_args()
    if not 1 <= a.port <= 65535 or not 1 <= a.idle <= 86400:
        parser.error('invalid port/idle')
    try:
        serve(a.port, a.idle, a.uv)
    except (Exception, SystemExit) as e:
        # Only record type/exit code, never upstream request data or API keys.
        Path(__file__).with_name('last-start-error.json').write_text(json.dumps({
            'type': type(e).__name__, 'code': getattr(e, 'errno', None),
            'at': int(time.time())}), encoding='utf-8')
        raise
