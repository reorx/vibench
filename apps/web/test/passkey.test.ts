import { passkeyUserHandle } from '@vibench/connection/passkey';
import type { WebAuthnJSON } from '@vibench/http';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/client.ts';
import {
  checkPasskeyName,
  forgetUnknownPasskey,
  guessDeviceName,
  passkeyFailure,
  passkeySiteMismatch,
  type WebAuthn,
} from '../src/lib/passkey.ts';

// What the passkey pages make of the browser and of the server (kb/plans/2026-10-28-public-access/passkey-login.md):
// which failures of the system's passkey sheet the user caused, what a new device is called before
// the user names it, the registration link's token in the address's fragment, and what the page
// says of a link that cannot be used.

/** An error as the browser library throws it: a DOMException's name, and its own code when it knows why. */
function webAuthnError(name: string, code?: string, message = 'The operation either timed out or was not allowed.') {
  return Object.assign(new Error(message), { name, ...(code ? { code } : {}) });
}

describe('系统面板的失败归类', () => {
  it('登录只在浏览器库确认 RP ID 不匹配时提示重新配对，不从英文原文猜测', () => {
    expect(passkeySiteMismatch(webAuthnError('SecurityError', 'ERROR_INVALID_RP_ID', '域名不匹配'))).toBe(true);
    expect(passkeySiteMismatch(webAuthnError('SecurityError', 'ERROR_INVALID_DOMAIN'))).toBe(false);
    expect(passkeySiteMismatch(new DOMException('The RP ID "x" is invalid for this domain', 'SecurityError'))).toBe(
      false,
    );
    expect(passkeySiteMismatch(new ApiError(401, 'passkey_other_host', '另一台主机'))).toBe(false);
  });

  it('用户在系统面板里取消（NotAllowedError，库原样转出）是取消，不显示错误', () => {
    expect(passkeyFailure(webAuthnError('NotAllowedError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'))).toBe('cancelled');
    // A bare DOMException, as a browser throws it without the library.
    expect(passkeyFailure(new DOMException('cancelled', 'NotAllowedError'))).toBe('cancelled');
  });

  it('被中止的仪式也是取消', () => {
    expect(passkeyFailure(webAuthnError('AbortError', 'ERROR_CEREMONY_ABORTED'))).toBe('cancelled');
  });

  it('这台设备已经注册过（excludeCredentials 命中）', () => {
    expect(passkeyFailure(webAuthnError('InvalidStateError', 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'))).toBe(
      'already_registered',
    );
  });

  it('浏览器不支持 WebAuthn', () => {
    expect(passkeyFailure(new Error('WebAuthn is not supported in this browser'))).toBe('unsupported');
  });

  it('NotSupportedError（没有能用的验证器、不支持可发现凭据）也算不支持，不当成别的错误显示英文原文', () => {
    // As Chromium throws it from navigator.credentials.get() with no authenticator; the library passes it on.
    const raw = new DOMException(
      "Resident credentials or empty 'allowCredentials' lists are not supported at this time.",
      'NotSupportedError',
    );
    expect(passkeyFailure(raw)).toBe('unsupported');
    // From create(): the library wraps it with a code of its own and keeps the name.
    expect(
      passkeyFailure(
        webAuthnError(
          'NotSupportedError',
          'ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG',
          'No available authenticator supported any of the specified pubKeyCredParams algorithms',
        ),
      ),
    ).toBe('unsupported');
  });

  it('其余的都是 other：库认出的其他原因、Server 的错误、不是 Error 的值', () => {
    expect(passkeyFailure(webAuthnError('SecurityError', 'ERROR_INVALID_RP_ID', 'The RP ID "x" is invalid'))).toBe(
      'other',
    );
    expect(passkeyFailure(new ApiError(401, 'passkey_failed', '通行密钥验证没有通过，请再试一次'))).toBe('other');
    expect(passkeyFailure('oops')).toBe('other');
    expect(passkeyFailure(undefined)).toBe('other');
  });
});

describe('主机拒绝的通行密钥：只在确认是这台主机自己的、已经删掉的时候才让浏览器忘掉', () => {
  // Every host shares one RP (app.vibench.dev): the system's picker offers other hosts' keys too
  // (private archive: 2026-11-02-hosted-relay-pair-server.md「续：跨主机钥匙（T12c）」).
  const PINNED = `rh_${'A'.repeat(43)}`;
  const OTHER = `rh_${'B'.repeat(43)}`;
  const OPTIONS: WebAuthnJSON = { challenge: 'c', rpId: 'app.vibench.dev', userVerification: 'required' };

  function sheet() {
    const forgotten: string[][] = [];
    const webauthn: WebAuthn = {
      supported: () => true,
      authenticate: async () => ({}),
      register: async () => ({}),
      forget: async (rpId, credentialId) => {
        forgotten.push([rpId, credentialId]);
      },
    };
    return { webauthn, forgotten };
  }
  const answer = (userHandle: string | undefined): WebAuthnJSON => ({
    id: 'cred_1',
    type: 'public-key',
    response: { clientDataJSON: 'x', authenticatorData: 'x', signature: 'x', ...(userHandle ? { userHandle } : {}) },
  });
  const unknown = (userId?: string) =>
    new ApiError(401, 'passkey_unknown', '这台设备上没有能用的通行密钥', undefined, undefined, userId);

  it('passkey_unknown，钥匙的 handle 就是钉住的主机给这个用户的：让浏览器忘掉它', async () => {
    const { webauthn, forgotten } = sheet();
    const response = answer(await passkeyUserHandle(PINNED, 'usr_1'));
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_1'), OPTIONS, response)).toBe(true);
    expect(forgotten).toEqual([['app.vibench.dev', 'cred_1']]);
  });

  it('passkey_other_host（别的 Mac 的、重新加入中转之前的）：不发任何信号', async () => {
    const { webauthn, forgotten } = sheet();
    const response = answer(await passkeyUserHandle(OTHER, 'usr_1'));
    const error = new ApiError(401, 'passkey_other_host', '这把通行密钥不是这台主机现在的');
    expect(await forgetUnknownPasskey(webauthn, PINNED, error, OPTIONS, response)).toBe(false);
    expect(forgotten).toEqual([]);
  });

  it('主机说 passkey_unknown，但钥匙的 handle 是别的主机的：不听主机的，不忘', async () => {
    // A host (dishonest, or wrong) cannot make the browser forget another host's key.
    const { webauthn, forgotten } = sheet();
    const response = answer(await passkeyUserHandle(OTHER, 'usr_1'));
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_1'), OPTIONS, response)).toBe(false);
    // Nor with another user's ID that it names.
    const ours = answer(await passkeyUserHandle(PINNED, 'usr_1'));
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_2'), OPTIONS, ours)).toBe(false);
    expect(forgotten).toEqual([]);
  });

  it('缺了 handle、缺了 userId、缺了 rpId，或者是别的错误：不忘', async () => {
    const { webauthn, forgotten } = sheet();
    const ours = answer(await passkeyUserHandle(PINNED, 'usr_1'));
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_1'), OPTIONS, answer(undefined))).toBe(false);
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown(), OPTIONS, ours)).toBe(false);
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_1'), { challenge: 'c' }, ours)).toBe(false);
    const failed = new ApiError(401, 'passkey_failed', '通行密钥验证没有通过');
    expect(await forgetUnknownPasskey(webauthn, PINNED, failed, OPTIONS, ours)).toBe(false);
    expect(forgotten).toEqual([]);
  });

  it('浏览器的信号不返回（Safari 的已知问题）也不卡住：不等它', async () => {
    const forgotten: string[] = [];
    const webauthn: WebAuthn = {
      supported: () => true,
      authenticate: async () => ({}),
      register: async () => ({}),
      forget: (_rpId, credentialId) => {
        forgotten.push(credentialId);
        return new Promise(() => undefined);
      },
    };
    const response = answer(await passkeyUserHandle(PINNED, 'usr_1'));
    expect(await forgetUnknownPasskey(webauthn, PINNED, unknown('usr_1'), OPTIONS, response)).toBe(true);
    expect(forgotten).toEqual(['cred_1']);
  });
});

describe('按设备猜默认名字', () => {
  const UA = {
    iphone:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    android:
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
    windows:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  };

  it('iPhone、iPad、Mac、Android、Windows', () => {
    expect(guessDeviceName(UA.iphone)).toBe('iPhone');
    expect(guessDeviceName(UA.ipad)).toBe('iPad');
    expect(guessDeviceName(UA.mac)).toBe('Mac');
    expect(guessDeviceName(UA.android)).toBe('Android');
    expect(guessDeviceName(UA.windows)).toBe('Windows');
  });

  it('iPadOS 的 Safari 自称 Mac：有多点触控时是 iPad', () => {
    expect(guessDeviceName(UA.mac, 5)).toBe('iPad');
    expect(guessDeviceName(UA.mac, 0)).toBe('Mac');
  });

  it('认不出的是「这台设备」', () => {
    expect(guessDeviceName(UA.linux)).toBe('这台设备');
    expect(guessDeviceName('')).toBe('这台设备');
  });
});

describe('通行密钥的名字', () => {
  it('空白不能提交，不说原因', () => {
    expect(checkPasskeyName('')).toEqual({ ok: false });
    expect(checkPasskeyName('  \n ')).toEqual({ ok: false });
  });

  it('最长 60 个字符，按看到的字符数（和 Server 一样）', () => {
    expect(checkPasskeyName('😀'.repeat(60))).toEqual({ ok: true });
    expect(checkPasskeyName('a'.repeat(61))).toEqual({ ok: false, reason: '名字不能超过 60 个字' });
  });

  it('首尾的空白照样算在名字里，原样提交', () => {
    expect(checkPasskeyName(' iPhone ')).toEqual({ ok: true });
  });
});
