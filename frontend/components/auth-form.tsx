"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { API_BASE_URL } from "@/lib/api";
import { LOGIN_PATH, SIGN_UP_PATH, saveAuth } from "@/lib/auth";
import { serverWake } from "@/lib/server-wake";
import { SIGN_IN_TITLE, SIGN_UP_TITLE } from "@/lib/site";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { ServerWakeNote } from "@/components/server-wake-note";
import { cn, focusRing } from "@/lib/utils";

export type AuthMode = "login" | "signup" | "forgot" | "reset";

interface AuthError {
  field?: string;
  message: string;
  /** info = neutral notice (e.g. reset done), not an error */
  tone?: "info";
}

/**
 * Sign in, create an account, and reset a password. /sign-in starts in "login",
 * /sign-up in "signup". Switching between those two updates the address without
 * remounting, so what was typed stays; forgot/reset live on /sign-in.
 */
export default function AuthForm({ initialMode = "login" }: { initialMode?: AuthMode }) {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  const [success, setSuccess] = useState(false);
  const [resetToken, setResetToken] = useState("");

  const switchMode = (next: AuthMode) => {
    const path = next === "signup" ? SIGN_UP_PATH : LOGIN_PATH;
    if (window.location.pathname !== path) {
      window.history.replaceState(null, "", path);
      document.title = next === "signup" ? SIGN_UP_TITLE : SIGN_IN_TITLE;
    }
    setMode(next);
    setError(null);
    setPassword("");
    setConfirmPassword("");
  };

  const requestReset = () => {
    if (window.location.pathname !== LOGIN_PATH) {
      window.history.replaceState(null, "", LOGIN_PATH);
      document.title = SIGN_IN_TITLE;
    }
    setMode("forgot");
    setError(null);
    setPassword("");
    setConfirmPassword("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === "signup" || mode === "reset") {
      if (password.length < 8) {
        setError({ field: "password", message: "Password must be at least 8 characters." });
        return;
      }
      if (password !== confirmPassword) {
        setError({ field: "confirmPassword", message: "Passwords do not match." });
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = mode === "login"
        ? "/auth/login"
        : mode === "signup"
          ? "/auth/signup"
          : mode === "forgot"
            ? "/auth/password-reset/request"
            : "/auth/password-reset/confirm";
      const body = mode === "forgot"
        ? { email }
        : mode === "reset"
          ? { token: resetToken, new_password: password }
          : { email, password };
      const res = await serverWake.track(
        fetch(`${API_BASE_URL}${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

      const data = await res.json();

      if (!res.ok) {
        const detail = data?.detail ?? "Something went wrong. Please try again.";
        setError({ message: typeof detail === "string" ? detail : JSON.stringify(detail) });
        return;
      }

      if (mode === "forgot") {
        if (data.reset_token) {
          setResetToken(data.reset_token);
          setMode("reset");
          setPassword("");
          setConfirmPassword("");
          setError({ message: "Reset token created for local development. Set a new password below.", tone: "info" });
        } else {
          setError({ message: data.message, tone: "info" });
        }
        return;
      }

      if (mode === "reset") {
        setMode("login");
        setPassword("");
        setConfirmPassword("");
        setResetToken("");
        setError({ message: "Password reset. Sign in with your new password.", tone: "info" });
        return;
      }

      // Store tokens
      if (data.access_token) saveAuth(data);

      setSuccess(true);
      setTimeout(() => router.push("/dashboard"), 800);
    } catch {
      setError({ message: "Network error. Is the backend running?" });
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="flex flex-col gap-1 animate-fade-in" role="status">
        <h2 className="text-lg font-medium text-ink">Signed in</h2>
        <p className="text-base text-ink-2">Opening your notebooks…</p>
      </div>
    );
  }

  // Typing again clears a stale error (field or form level); validation re-runs on submit.
  const clearError = () => {
    if (error && error.tone !== "info") setError(null);
  };

  const heading = {
    login: "Sign in",
    signup: "Create an account",
    forgot: "Reset your password",
    reset: "Set a new password",
  }[mode];
  const intro = {
    login: null,
    signup: "Your notebooks and PDFs are private to your account.",
    forgot: "Enter the email you signed up with. In production the reset link arrives by email.",
    reset: "Paste the reset token, then choose a new password.",
  }[mode];
  const needsConfirm = mode === "signup" || mode === "reset";
  const submitLabel = loading
    ? { login: "Signing in…", signup: "Creating account…", forgot: "Requesting reset…", reset: "Resetting password…" }[mode]
    : { login: "Sign in", signup: "Create account", forgot: "Request reset", reset: "Set new password" }[mode];

  // Inline links: padding widens the hit area without moving the text.
  const textLink = cn(
    "-my-2 inline-block py-2",
    "rounded-sm font-medium text-ink underline decoration-rule-control underline-offset-[3px] transition-colors duration-1 hover:decoration-ink",
    focusRing,
  );

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-col gap-1">
        <h2 className="text-lg font-medium text-ink">{heading}</h2>
        {intro && <p className="text-base text-ink-2">{intro}</p>}
      </div>

      <form key={mode} onSubmit={handleSubmit} className="flex flex-col gap-4 animate-fade-in">
        <Field label="Email">
          <Input
            type="email"
            required
            autoComplete="email"
            autoFocus={mode !== "login"}
            value={email}
            onChange={(e) => { setEmail(e.target.value); clearError(); }}
            placeholder="you@company.com"
          />
        </Field>

        {mode !== "forgot" && (
          <Field
            label={mode === "reset" ? "New password" : "Password"}
            hint={needsConfirm ? "At least 8 characters." : undefined}
            error={error?.field === "password" ? error.message : undefined}
            labelAction={
              mode === "login" ? (
                <button type="button" onClick={requestReset} className={cn(textLink, "text-sm font-normal text-ink-2 hover:text-ink")}>
                  Forgot password
                </button>
              ) : undefined
            }
          >
            <PasswordInput
                required
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => { setPassword(e.target.value); clearError(); }}
            />
          </Field>
        )}

        {needsConfirm && (
          <Field label="Confirm password" error={error?.field === "confirmPassword" ? error.message : undefined}>
            <PasswordInput
                required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => { setConfirmPassword(e.target.value); clearError(); }}
            />
          </Field>
        )}

        {mode === "reset" && (
          <Field label="Reset token">
            <Input value={resetToken} onChange={(e) => { setResetToken(e.target.value); clearError(); }} required className="font-mono text-sm" />
          </Field>
        )}

        {error && !error.field && (
          <p
            role={error.tone === "info" ? "status" : "alert"}
            className={cn(
              "rounded-md border px-3 py-2 text-sm",
              error.tone === "info" ? "border-rule bg-surface-2 text-ink-2" : "border-danger/30 bg-danger/5 text-danger",
            )}
          >
            {error.message}
          </p>
        )}

        <Button type="submit" disabled={loading} className="mt-2 w-full">
          {submitLabel}
        </Button>
        <ServerWakeNote />
      </form>

      <p className="mt-6 text-base text-ink-2">
        {mode === "login" && (
          <>
            No account?{" "}
            <button type="button" onClick={() => switchMode("signup")} className={textLink}>
              Create one
            </button>
          </>
        )}
        {mode === "signup" && (
          <>
            Have an account?{" "}
            <button type="button" onClick={() => switchMode("login")} className={textLink}>
              Sign in
            </button>
          </>
        )}
        {(mode === "forgot" || mode === "reset") && (
          <button type="button" onClick={() => switchMode("login")} className={textLink}>
            Back to sign in
          </button>
        )}
      </p>
    </div>
  );
}
