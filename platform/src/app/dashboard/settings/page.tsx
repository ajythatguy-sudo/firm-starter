'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'

interface User {
  name: string
  surname: string
  email: string
  phone?: string
  country?: string
  isAdmin?: boolean
}

export default function SettingsPage() {
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [profile, setProfile] = useState({ name: '', surname: '', phone: '', country: '' })
  const [passwords, setPasswords] = useState({ current: '', new: '', confirm: '' })
  const [discordStatus, setDiscordStatus] = useState<{ linked: boolean; discordUserId: string | null } | null>(null)
  const [discordSaving, setDiscordSaving] = useState(false)

  useEffect(() => {
    fetchUser()
    fetchDiscordStatus()
  }, [])

  const fetchUser = async () => {
    try {
      const res = await fetch('/api/auth/me')
      if (!res.ok) {
        router.push('/login')
        return
      }
      const data = await res.json()
      setUser(data.user)
      setProfile({
        name: data.user.name || '',
        surname: data.user.surname || '',
        phone: data.user.phone || '',
        country: data.user.country || '',
      })
    } catch {
      router.push('/login')
    } finally {
      setLoading(false)
    }
  }

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setMessage('')
    try {
      const res = await fetch('/api/settings/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile),
      })
      if (res.ok) {
        setMessage('Profile updated successfully!')
      } else {
        const data = await res.json()
        setMessage(data.error || 'Failed to update')
      }
    } catch {
      setMessage('Failed to update')
    } finally {
      setSaving(false)
    }
  }

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (passwords.new !== passwords.confirm) {
      setMessage('Passwords do not match')
      return
    }
    setSaving(true)
    setMessage('')
    try {
      const res = await fetch('/api/settings/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: passwords.current,
          newPassword: passwords.new,
        }),
      })
      if (res.ok) {
        setMessage('Password changed!')
        setPasswords({ current: '', new: '', confirm: '' })
      } else {
        const data = await res.json()
        setMessage(data.error || 'Failed to change password')
      }
    } catch {
      setMessage('Failed to change password')
    } finally {
      setSaving(false)
    }
  }

  const fetchDiscordStatus = async () => {
    try {
      const res = await fetch('/api/discord/link')
      if (res.ok) {
        const data = await res.json()
        setDiscordStatus(data)
      }
    } catch {

    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const discord = params.get('discord')
    if (discord === 'linked') {
      setMessage('Discord account linked successfully!')
      fetchDiscordStatus()
      window.history.replaceState({}, '', '/dashboard/settings')
    } else if (discord === 'cancelled') {
      setMessage('Discord linking was cancelled.')
      window.history.replaceState({}, '', '/dashboard/settings')
    } else if (discord === 'error') {
      const reason = params.get('reason')
      const messages: Record<string, string> = {
        already_linked: 'This Discord account is already linked to another user.',
        not_configured: 'Discord integration is not configured yet.',
        invalid_session: 'Your session expired. Please log in again.',
      }
      setMessage(messages[reason || ''] || 'Failed to link Discord. Please try again.')
      window.history.replaceState({}, '', '/dashboard/settings')
    }
  }, [])

  const connectDiscord = async () => {
    try {
      const res = await fetch('/api/discord/auth-url')
      if (!res.ok) {
        const data = await res.json()
        setMessage(data.error === 'Discord not configured'
          ? 'Discord integration is not configured yet.'
          : 'Please log in again to link Discord.')
        return
      }
      const { url } = await res.json()
      window.location.href = url
    } catch {
      setMessage('Failed to connect to Discord. Please try again.')
    }
  }

  const unlinkDiscord = async () => {
    setDiscordSaving(true)
    setMessage('')
    try {
      const res = await fetch('/api/discord/link', { method: 'DELETE' })
      if (res.ok) {
        setDiscordStatus({ linked: false, discordUserId: null })
        setMessage('Discord account unlinked successfully!')
      } else {
        const data = await res.json()
        setMessage(data.error || 'Failed to unlink Discord')
      }
    } catch {
      setMessage('Failed to unlink Discord')
    } finally {
      setDiscordSaving(false)
    }
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  return (
    <DashboardShell isAdmin={user?.isAdmin}>
        <div className="mb-8">
          <h1 className="text-3xl font-bold">Settings</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">Manage your account</p>
        </div>

        {message && (
          <div className={`mb-6 px-4 py-3 rounded-lg ${
            message.includes('success') || message.includes('changed')
              ? 'alert alert-success'
              : 'alert alert-error'
          }`}>
            {message}
          </div>
        )}

        <div className="grid lg:grid-cols-2 gap-8">
          { }
          <div className="card">
            <h2 className="text-xl font-semibold mb-6">Profile</h2>
            <form onSubmit={saveProfile} className="space-y-5">
              <div>
                <label className="label">Email</label>
                <input type="email" className="input opacity-50" value={user?.email} disabled />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">First Name</label>
                  <input
                    type="text"
                    className="input"
                    value={profile.name}
                    onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">Last Name</label>
                  <input
                    type="text"
                    className="input"
                    value={profile.surname}
                    onChange={(e) => setProfile({ ...profile, surname: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label className="label">Phone</label>
                <input
                  type="tel"
                  className="input"
                  value={profile.phone}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                  placeholder="+1 (555) 000-0000"
                />
              </div>
              <button type="submit" disabled={saving} className="btn btn-primary w-full">
                {saving ? <span className="spinner" /> : 'Save Changes'}
              </button>
            </form>
          </div>

          { }
          <div className="card">
            <h2 className="text-xl font-semibold mb-6">Change Password</h2>
            <form onSubmit={changePassword} className="space-y-5">
              <div>
                <label className="label">Current Password</label>
                <input
                  type="password"
                  className="input"
                  value={passwords.current}
                  onChange={(e) => setPasswords({ ...passwords, current: e.target.value })}
                />
              </div>
              <div>
                <label className="label">New Password</label>
                <input
                  type="password"
                  className="input"
                  value={passwords.new}
                  onChange={(e) => setPasswords({ ...passwords, new: e.target.value })}
                />
              </div>
              <div>
                <label className="label">Confirm Password</label>
                <input
                  type="password"
                  className="input"
                  value={passwords.confirm}
                  onChange={(e) => setPasswords({ ...passwords, confirm: e.target.value })}
                />
              </div>
              <button type="submit" disabled={saving} className="btn btn-secondary w-full">
                {saving ? <span className="spinner" /> : 'Change Password'}
              </button>
            </form>
          </div>
        </div>

        { }
        <div className="card mt-8">
          <div className="flex items-center gap-3 mb-6">
            <svg className="w-6 h-6 text-[#5865F2]" viewBox="0 0 24 24" fill="currentColor">
              <path d="M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
            </svg>
            <h2 className="text-xl font-semibold">Discord</h2>
          </div>

          {discordStatus?.linked ? (
            <div>
              <div className="flex items-center gap-3 mb-4">
                <div className="flex items-center gap-2 px-3 py-2 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 rounded-lg">
                  <div className="w-2 h-2 bg-emerald-500 rounded-full" />
                  <span className="text-sm font-medium text-emerald-700 dark:text-emerald-300">Connected</span>
                </div>
                <span className="text-sm text-slate-600 dark:text-slate-300 font-mono">{discordStatus.discordUserId}</span>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                Your Discord account is linked. You'll automatically receive roles based on your trading status.
              </p>
              <button
                onClick={unlinkDiscord}
                disabled={discordSaving}
                className="btn btn-secondary text-sm"
              >
                {discordSaving ? <span className="spinner" /> : 'Unlink Discord'}
              </button>
            </div>
          ) : (
            <div>
              <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                Link your Discord account to get automatic role assignments in our community server based on your trading status.
              </p>
              <button
                onClick={connectDiscord}
                className="inline-flex items-center gap-2 bg-[#5865F2] text-white px-5 py-2.5 rounded-lg font-medium hover:bg-[#4752C4] transition-colors"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
                </svg>
                Connect Discord
              </button>
            </div>
          )}
        </div>

        {

 }
        <a
          href="/dashboard/upgrades"
          className="card mt-8 flex items-center justify-between gap-3 hover:border-red-200 dark:border-red-900/40 dark:hover:border-red-900/40 transition-colors no-underline"
        >
          <div className="flex items-center gap-3 min-w-0">
            <svg className="w-6 h-6 text-blue-600 dark:text-blue-400 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
            </svg>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Level 2 Market Data</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Manage your L2 (Deepdom®) subscription on the Upgrades page · $50/month
              </p>
            </div>
          </div>
          <span className="text-sm text-red-500 dark:text-red-400 font-medium whitespace-nowrap flex-shrink-0">Open →</span>
        </a>

    </DashboardShell>
  )
}
