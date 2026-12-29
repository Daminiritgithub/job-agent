"""Sends signed requests to the Worker. Each signature expires in five minutes and works once."""

import hashlib
import hmac
import json
import secrets
import time
import urllib.error
import urllib.request


class ApiError(Exception):
    pass


class Api:
    def __init__(self, origin: str, key: str):
        self.origin = origin.rstrip("/")
        self.key = key.encode()

    def post(self, path: str, data: dict) -> dict:
        path = f"/api/agent{path}"
        body = json.dumps(data).encode()
        request = urllib.request.Request(self.origin + path, data=body, headers=self.sign(path, body))
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise ApiError(f"{path} failed with HTTP {error.code}") from None
        except (OSError, ValueError) as error:
            raise ApiError(f"{path} failed ({type(error).__name__})") from None

    def sign(self, path: str, body: bytes) -> dict:
        moment, once = str(int(time.time())), secrets.token_hex(16)
        message = "\n".join([path, moment, once, hashlib.sha256(body).hexdigest()])
        return {
            "Content-Type": "application/json",
            "User-Agent": "job-agent/1.0",       # Cloudflare refuses Python's default name
            "X-Agent-Time": moment,
            "X-Agent-Once": once,
            "X-Agent-Signature": hmac.new(self.key, message.encode(), hashlib.sha256).hexdigest(),
        }
