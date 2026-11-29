"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";

import { ActionableStatus } from "@/components/shared/ActionableStatus";
import { friendlyErrorMessage } from "@/components/shared/error-copy";
import { LegalLinks } from "@/components/legal/LegalLinks";
import {
  Button,
  Checkbox,
  FormField,
  IconButton,
  Input,
} from "@/components/ui";
import {
  CLIENT_DEVICE_ID_HEADER,
  CLIENT_DEVICE_TOUCH_POINTS_HEADER,
  CLIENT_DEVICE_TYPE_HEADER,
  detectBrowserDeviceType,
  detectBrowserTouchPoints,
  getBrowserDeviceId,
  withBrowserAuthLock,
} from "@/lib/session-device";
import { safeNextPath } from "@/lib/safe-next-path";
import { cn } from "@/lib/utils";

type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code?: string; message: string } };

export function RegisterForm({
  inviteOnly,
  nextPath,
}: {
  inviteOnly: boolean;
  nextPath?: string;
}): React.ReactElement {
  const router = useRouter();
  const safeNext = safeNextPath(nextPath);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [crossBorderAccepted, setCrossBorderAccepted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const passwordStrength = Math.min(
    4,
    [
      password.length >= 8,
      /[A-Z]/.test(password),
      /\d/.test(password),
      /[^A-Za-z0-9]/.test(password),
    ].filter(Boolean).length,
  );
  const strengthTone: "danger" | "warning" | "success" =
    passwordStrength >= 4
      ? "success"
      : passwordStrength >= 3
        ? "warning"
        : "danger";
  const strengthBarClass: Record<typeof strengthTone, string> = {
    danger: "bg-danger",
    warning: "bg-warning",
    success: "bg-success",
  };
  const strengthTextClass: Record<typeof strengthTone, string> = {
    danger: "text-danger",
    warning: "text-warning",
    success: "text-success",
  };
  const strengthLabel: Record<typeof strengthTone, string> = {
    danger: "弱",
    warning: "中",
    success: "强",
  };
  const canSubmit =
    email.trim().length > 0 &&
    password.length >= 8 &&
    confirmPassword === password &&
    accepted &&
    crossBorderAccepted &&
    (!inviteOnly || inviteCode.trim().length > 0) &&
    !isSubmitting;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const response = await withBrowserAuthLock(() => {
        const deviceId = getBrowserDeviceId();

        return fetch("/api/auth/register", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [CLIENT_DEVICE_ID_HEADER]: deviceId,
            [CLIENT_DEVICE_TYPE_HEADER]: detectBrowserDeviceType(),
            [CLIENT_DEVICE_TOUCH_POINTS_HEADER]: detectBrowserTouchPoints(),
          },
          body: JSON.stringify({
            email: email.trim(),
            name: name.trim() || undefined,
            password,
            inviteCode: inviteCode.trim() || undefined,
            acceptTerms: true,
            acceptCrossBorder: true,
          }),
        });
      });
      const payload = (await response.json()) as ApiResponse<unknown>;

      if (!payload.ok) {
        throw new Error(
          friendlyErrorMessage(payload.error, "注册失败，请检查输入后重试。"),
        );
      }

      router.push(safeNext);
      router.refresh();
    } catch (registerError) {
      setError(
        friendlyErrorMessage(
          registerError instanceof Error ? registerError.message : null,
          "注册失败，请检查输入后重试。",
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form className="space-y-4 text-sm tracking-normal" onSubmit={submit}>
      <FormField label="邮箱" htmlFor="register-email" required>
        <Input
          id="register-email"
          controlSize="lg"
          className="h-11 text-base tracking-normal sm:text-sm"
          placeholder="you@example.com"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </FormField>

      <FormField label="用户名" htmlFor="register-name">
        <Input
          id="register-name"
          controlSize="lg"
          className="h-11 text-base tracking-normal sm:text-sm"
          placeholder="可选"
          value={name}
          autoComplete="name"
          onChange={(event) => setName(event.target.value)}
        />
      </FormField>

      <FormField label="密码" htmlFor="register-password" required>
        <div className="relative">
          <Input
            id="register-password"
            controlSize="lg"
            placeholder="至少 8 位"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="h-11 pr-12 text-base tracking-normal sm:text-sm"
            required
          />
          <IconButton
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            className="absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2"
            aria-pressed={showPassword}
            aria-label={showPassword ? "隐藏密码" : "显示密码"}
            title={showPassword ? "隐藏密码" : "显示密码"}
          >
            {showPassword ? <EyeOff /> : <Eye />}
          </IconButton>
        </div>
        <div className="mt-2 grid grid-cols-4 gap-1">
          {Array.from({ length: 4 }).map((_, index) => (
            <span
              key={index}
              className={cn(
                "h-1 rounded-sm bg-surface-2 transition-colors",
                index < passwordStrength && strengthBarClass[strengthTone],
              )}
            />
          ))}
        </div>
        {password.length > 0 ? (
          <p
            className={cn(
              "mt-1 text-xs transition-colors",
              strengthTextClass[strengthTone],
            )}
          >
            {strengthLabel[strengthTone]}
          </p>
        ) : null}
      </FormField>

      <FormField
        label="确认密码"
        htmlFor="register-confirm"
        error={
          confirmPassword.length > 0 && confirmPassword !== password
            ? "两次输入的密码不一致"
            : undefined
        }
        required
      >
        <div className="relative">
          <Input
            id="register-confirm"
            controlSize="lg"
            placeholder="再次输入密码"
            type={showConfirmPassword ? "text" : "password"}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            className="h-11 pr-12 text-base tracking-normal sm:text-sm"
            required
          />
          <IconButton
            type="button"
            onClick={() => setShowConfirmPassword((value) => !value)}
            className="absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2"
            aria-pressed={showConfirmPassword}
            aria-label={showConfirmPassword ? "隐藏密码" : "显示密码"}
            title={showConfirmPassword ? "隐藏密码" : "显示密码"}
          >
            {showConfirmPassword ? <EyeOff /> : <Eye />}
          </IconButton>
        </div>
      </FormField>

      {inviteOnly ? (
        <FormField label="邀请码" htmlFor="invite-code" required>
          <Input
            id="invite-code"
            controlSize="lg"
            className="h-11 text-base tracking-normal sm:text-sm"
            placeholder="输入管理员发放的邀请码"
            value={inviteCode}
            onChange={(event) => setInviteCode(event.target.value)}
            required
          />
        </FormField>
      ) : null}

      <div className="space-y-3 rounded-lg border border-border bg-surface-2/40 p-3">
        <label className="flex items-start gap-2 text-sm leading-6 text-text-muted">
          <Checkbox
            checked={accepted}
            className="mt-1"
            required
            onChange={(event) => setAccepted(event.target.checked)}
          />
          <span>
            我已阅读并同意
            <LegalLinks className="text-text-muted" />
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm leading-6 text-text-muted">
          <Checkbox
            checked={crossBorderAccepted}
            className="mt-1"
            required
            onChange={(event) => setCrossBorderAccepted(event.target.checked)}
          />
          <span>
            我同意将提示词与上传图片提供给境外模型服务商处理（用于生成内容）
          </span>
        </label>
      </div>

      {error ? (
        <ActionableStatus
          tone="danger"
          title="无法创建账户"
          description={error}
          className="rounded-none border-0 bg-transparent p-0 shadow-none sm:p-0"
        />
      ) : null}

      <Button
        className="w-full text-sm tracking-normal"
        disabled={!canSubmit}
        loading={isSubmitting}
        size="lg"
        type="submit"
        variant="primary"
        rightIcon={<ArrowRight className="h-4 w-4" strokeWidth={1.6} />}
      >
        {isSubmitting ? "创建中" : "创建账户"}
      </Button>
    </form>
  );
}
