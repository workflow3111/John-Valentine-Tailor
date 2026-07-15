#!/usr/bin/env python3
import asyncio
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

try:
    import websockets
except Exception as exc:
    print(json.dumps({
        "ok": False,
        "message": "Python websockets package is not available.",
        "details": str(exc),
    }))
    sys.exit(1)


DEV_CHROME_PORT = os.environ.get("DEV_CHROME_PORT", "9222")
CHATGPT_URL = os.environ.get("CHATGPT_URL", "https://chatgpt.com/")


def http_json(url, method="GET"):
    request = urllib.request.Request(url, method=method)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read().decode("utf-8"))


def open_chatgpt_target():
    encoded_url = urllib.parse.quote(CHATGPT_URL, safe="")
    new_url = f"http://127.0.0.1:{DEV_CHROME_PORT}/json/new?{encoded_url}"

    try:
        return http_json(new_url, method="PUT")
    except urllib.error.HTTPError:
        return http_json(new_url, method="GET")


def emit(result, exit_code=0):
    print(json.dumps(result))
    sys.exit(exit_code)


async def fill_prompt(websocket_url, prompt):
    message_id = 0

    async with websockets.connect(websocket_url, max_size=None) as websocket:
        async def send(method, params=None):
            nonlocal message_id
            message_id += 1
            current_id = message_id
            await websocket.send(json.dumps({
                "id": current_id,
                "method": method,
                "params": params or {},
            }))

            while True:
                message = json.loads(await websocket.recv())
                if message.get("id") == current_id:
                    return message

        await send("Page.enable")
        await send("Runtime.enable")
        await asyncio.sleep(1)

        async def evaluate_when_ready(expression, await_promise=False):
            last_result = None
            for _ in range(40):
                result = await send("Runtime.evaluate", {
                    "expression": expression,
                    "awaitPromise": await_promise,
                    "returnByValue": True,
                })
                last_result = result
                error_message = result.get("error", {}).get("message", "")
                if "Cannot find default execution context" not in error_message:
                    return result
                await asyncio.sleep(0.5)
            return last_result

        focus_expression = r"""
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const selectors = [
    '#prompt-textarea',
    'textarea[data-id="root"]',
    'textarea[placeholder]',
    'textarea',
    '[data-testid="composer-text-input"]',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    '[role="textbox"]'
  ];

  const findInput = () => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element) return { element, selector };
    }
    return null;
  };

  const clearInput = (element) => {
    element.focus();

    if ('value' in element) {
      const prototype = element.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (setter) setter.call(element, '');
      else element.value = '';
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('delete');
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  };

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const found = findInput();
    if (found) {
      clearInput(found.element);
      return {
        ok: true,
        selector: found.selector,
        tag: found.element.tagName,
        url: location.href,
        title: document.title
      };
    }

    await sleep(500);
  }

  return {
    ok: false,
    message: 'Could not find the ChatGPT prompt input.',
    url: location.href,
    title: document.title,
    bodyPreview: document.body?.innerText?.slice(0, 500) || ''
  };
})()
"""
        focus_result = await evaluate_when_ready(focus_expression, await_promise=True)
        if focus_result.get("error") or focus_result.get("result", {}).get("exceptionDetails"):
            return {
                "ok": False,
                "message": "Could not evaluate the ChatGPT input finder.",
                "details": json.dumps(focus_result.get("error") or focus_result.get("result", {}).get("exceptionDetails")),
            }

        focus_value = focus_result.get("result", {}).get("result", {}).get("value", {})

        if not focus_value.get("ok"):
            return {
                "ok": False,
                "message": focus_value.get("message", "Could not focus ChatGPT input."),
                "tabUrl": focus_value.get("url"),
                "details": focus_value.get("bodyPreview") or focus_value.get("title"),
            }

        insert_result = await send("Input.insertText", {"text": prompt})
        if insert_result.get("error"):
            return {
                "ok": False,
                "message": "Chrome could not insert text into ChatGPT.",
                "tabUrl": focus_value.get("url"),
                "details": json.dumps(insert_result.get("error")),
            }

        verify_prefix = prompt[:80]
        verify_expression = f"""
(() => {{
  const selectors = [
    '#prompt-textarea',
    'textarea[data-id="root"]',
    'textarea[placeholder]',
    'textarea',
    '[data-testid="composer-text-input"]',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    '[role="textbox"]'
  ];

  for (const selector of selectors) {{
    const element = document.querySelector(selector);
    if (!element) continue;
    const text = 'value' in element ? element.value : (element.innerText || element.textContent || '');
    return {{
      ok: text.includes({json.dumps(verify_prefix)}),
      selector,
      length: text.length,
      url: location.href,
      title: document.title
    }};
  }}

  return {{
    ok: false,
    message: 'Prompt input disappeared after insert.',
    url: location.href,
    title: document.title
  }};
}})()
"""
        verify_result = await evaluate_when_ready(verify_expression)
        verify_value = verify_result.get("result", {}).get("result", {}).get("value", {})

        if verify_value.get("ok"):
            enter_down = await send("Input.dispatchKeyEvent", {
                "type": "keyDown",
                "key": "Enter",
                "code": "Enter",
                "windowsVirtualKeyCode": 13,
                "nativeVirtualKeyCode": 13,
                "unmodifiedText": "\r",
                "text": "\r",
            })
            enter_up = await send("Input.dispatchKeyEvent", {
                "type": "keyUp",
                "key": "Enter",
                "code": "Enter",
                "windowsVirtualKeyCode": 13,
                "nativeVirtualKeyCode": 13,
            })

            if enter_down.get("error") or enter_up.get("error"):
                return {
                    "ok": False,
                    "message": "ChatGPT opened and the prompt was inserted, but Enter could not be pressed.",
                    "tabUrl": verify_value.get("url") or focus_value.get("url"),
                    "details": json.dumps(enter_down.get("error") or enter_up.get("error")),
                }

            await asyncio.sleep(1)

            submit_verify_expression = f"""
(() => {{
  const selectors = [
    '#prompt-textarea',
    'textarea[data-id="root"]',
    'textarea[placeholder]',
    'textarea',
    '[data-testid="composer-text-input"]',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    '[role="textbox"]'
  ];

  for (const selector of selectors) {{
    const element = document.querySelector(selector);
    if (!element) continue;
    const text = 'value' in element ? element.value : (element.innerText || element.textContent || '');
    return {{
      ok: !text.includes({json.dumps(verify_prefix)}),
      selector,
      length: text.length,
      url: location.href,
      title: document.title
    }};
  }}

  return {{
    ok: true,
    message: 'Prompt input disappeared after submit.',
    url: location.href,
    title: document.title
  }};
}})()
"""
            submit_verify_result = await evaluate_when_ready(submit_verify_expression)
            submit_verify_value = submit_verify_result.get("result", {}).get("result", {}).get("value", {})

            if submit_verify_value.get("ok"):
                return {
                    "ok": True,
                    "message": "ChatGPT opened, the prompt was inserted, and Enter was pressed.",
                    "tabUrl": submit_verify_value.get("url") or verify_value.get("url"),
                }

            button_submit_expression = f"""
(async () => {{
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const inputSelectors = [
    '#prompt-textarea',
    'textarea[data-id="root"]',
    'textarea[placeholder]',
    'textarea',
    '[data-testid="composer-text-input"]',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"]',
    '[role="textbox"]'
  ];
  const buttonSelectors = [
    'button[data-testid="send-button"]',
    'button[data-testid="composer-submit-button"]',
    '[data-testid="send-button"]',
    '[data-testid="composer-submit-button"]',
    'button[aria-label="Send prompt"]',
    'button[aria-label="Send message"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="Submit"]'
  ];

  const getInputText = () => {{
    for (const selector of inputSelectors) {{
      const element = document.querySelector(selector);
      if (!element) continue;
      return 'value' in element ? element.value : (element.innerText || element.textContent || '');
    }}
    return '';
  }};

  const findButton = () => {{
    for (const selector of buttonSelectors) {{
      const element = document.querySelector(selector);
      const button = element?.tagName === 'BUTTON' ? element : element?.closest?.('button');
      if (
        button &&
        !button.disabled &&
        button.getAttribute('aria-disabled') !== 'true'
      ) {{
        return button;
      }}
    }}
    return null;
  }};

  for (let attempt = 0; attempt < 20; attempt += 1) {{
    const button = findButton();
    if (button) {{
      button.click();
      await sleep(700);
      const text = getInputText();
      return {{
        ok: !text.includes({json.dumps(verify_prefix)}),
        length: text.length,
        url: location.href,
        title: document.title
      }};
    }}

    await sleep(250);
  }}

  const text = getInputText();
  return {{
    ok: false,
    message: 'Send button was not ready.',
    length: text.length,
    url: location.href,
    title: document.title
  }};
}})()
"""
            button_submit_result = await evaluate_when_ready(button_submit_expression, await_promise=True)
            button_submit_value = button_submit_result.get("result", {}).get("result", {}).get("value", {})

            if button_submit_value.get("ok"):
                return {
                    "ok": True,
                    "message": "ChatGPT opened, the prompt was inserted, and it was submitted.",
                    "tabUrl": button_submit_value.get("url") or verify_value.get("url"),
                }

            return {
                "ok": False,
                "message": "ChatGPT opened and the prompt was inserted, but it could not be submitted automatically.",
                "tabUrl": button_submit_value.get("url") or submit_verify_value.get("url") or verify_value.get("url"),
                "details": f"Prompt remained in input after Enter. Length seen: {button_submit_value.get('length', submit_verify_value.get('length', 0))}",
            }

        return {
            "ok": False,
            "message": "ChatGPT opened, but the prompt could not be verified in the input.",
            "tabUrl": verify_value.get("url") or focus_value.get("url"),
            "details": f"Inserted length seen: {verify_value.get('length', 0)}",
        }


def main():
    prompt = sys.stdin.read()
    if not prompt.strip():
        emit({
            "ok": False,
            "message": "No prompt text was provided.",
        }, exit_code=1)

    try:
        version = http_json(f"http://127.0.0.1:{DEV_CHROME_PORT}/json/version")
    except Exception as exc:
        emit({
            "ok": False,
            "message": f"Dev Chrome is not reachable on port {DEV_CHROME_PORT}.",
            "details": str(exc),
        }, exit_code=1)

    target = open_chatgpt_target()
    websocket_url = target.get("webSocketDebuggerUrl")
    if not websocket_url:
        emit({
            "ok": False,
            "message": "Chrome did not return a debuggable ChatGPT tab.",
            "details": json.dumps(target),
        }, exit_code=1)

    try:
        result = asyncio.run(fill_prompt(websocket_url, prompt))
    except Exception as exc:
        emit({
            "ok": False,
            "message": "Could not fill the ChatGPT prompt.",
            "tabUrl": target.get("url"),
            "details": str(exc),
        }, exit_code=1)

    if "tabUrl" not in result:
        result["tabUrl"] = target.get("url") or version.get("webSocketDebuggerUrl")

    emit(result, exit_code=0 if result.get("ok") else 1)


if __name__ == "__main__":
    main()
