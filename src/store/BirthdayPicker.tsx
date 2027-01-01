import { useState } from 'react'

const DEFAULT_BASE_YEAR = 1995
const DEFAULT_MIN_YEAR = 1900

function normalizeDigits(raw: string): string {
  return raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\D/g, '')
    .slice(0, 4)
}

function daysInMonth(year: number, month: number): number {
  if (!month) return 31
  return new Date(Date.UTC(year || 2000, month, 0)).getUTCDate()
}

function parseIso(iso: string): { year: string; month: string; day: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!match) return { year: '', month: '', day: '' }
  return { year: match[1], month: match[2], day: match[3] }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export type BirthdayPickerProps = {
  value: string
  onChange: (iso: string) => void
  maxDate: string
  minYear?: number
  baseYear?: number
  required?: boolean
  error?: string
}

export function BirthdayPicker({
  value,
  onChange,
  maxDate,
  minYear = DEFAULT_MIN_YEAR,
  baseYear = DEFAULT_BASE_YEAR,
  required = false,
  error,
}: BirthdayPickerProps) {
  const maxYear = Number(maxDate.slice(0, 4))
  const maxMonth = Number(maxDate.slice(5, 7))
  const maxDay = Number(maxDate.slice(8, 10))

  const [parts, setParts] = useState(() => parseIso(value))

  const yearNum = parts.year.length === 4 ? Number(parts.year) : NaN
  const yearValid = Number.isInteger(yearNum) && yearNum >= minYear && yearNum <= maxYear
  const yearOutOfRange = parts.year.length === 4 && !yearValid

  const maxSelectableMonth = yearValid && yearNum === maxYear ? maxMonth : 12
  const monthNum = parts.month ? Number(parts.month) : 0
  const maxDaysInPicked = daysInMonth(yearValid ? yearNum : 2000, monthNum)
  const maxSelectableDay =
    yearValid && yearNum === maxYear && monthNum === maxMonth
      ? Math.min(maxDaysInPicked, maxDay)
      : maxDaysInPicked

  function commit(next: { year: string; month: string; day: string }) {
    const yNum = next.year.length === 4 ? Number(next.year) : NaN
    const yOk = Number.isInteger(yNum) && yNum >= minYear && yNum <= maxYear
    let nextMonth = next.month
    let nextDay = next.day

    // 超出上限的月、日清空讓客人重選，不默默改成別的日期。
    if (yOk && yNum === maxYear && Number(nextMonth) > maxMonth) nextMonth = ''
    if (nextMonth && nextDay) {
      const mNum = Number(nextMonth)
      const cap =
        yOk && yNum === maxYear && mNum === maxMonth
          ? Math.min(daysInMonth(yNum, mNum), maxDay)
          : daysInMonth(yOk ? yNum : 2000, mNum)
      if (Number(nextDay) > cap) nextDay = ''
    }

    const updated = { year: next.year, month: nextMonth, day: nextDay }
    setParts(updated)

    if (yOk && updated.month && updated.day) {
      const iso = `${updated.year}-${updated.month}-${updated.day}`
      onChange(iso <= maxDate ? iso : '')
    } else {
      onChange('')
    }
  }

  function stepYear(delta: number) {
    const current = yearValid ? yearNum : baseYear
    const target = clamp(current + delta, minYear, maxYear)
    commit({ ...parts, year: String(target) })
  }

  const hintMessage = error || (yearOutOfRange ? `請輸入 ${minYear}–${maxYear} 之間的西元年。` : '')

  return (
    <fieldset className="birthday-picker">
      <legend>生日</legend>
      <div className="birthday-year-row">
        <button
          type="button"
          className="birthday-step"
          aria-label="出生年份減 10 年"
          onClick={() => stepYear(-10)}
          disabled={yearValid && yearNum <= minYear}
        >
          -10 年
        </button>
        <input
          name="birthday_year"
          type="text"
          inputMode="numeric"
          autoComplete="bday-year"
          placeholder={String(baseYear)}
          maxLength={4}
          pattern="[0-9]{4}"
          aria-label="出生西元年"
          aria-invalid={hintMessage ? true : undefined}
          aria-describedby={hintMessage ? 'birthday-error' : 'birthday-hint'}
          required={required}
          value={parts.year}
          onChange={(e) => commit({ ...parts, year: normalizeDigits(e.target.value) })}
        />
        <button
          type="button"
          className="birthday-step"
          aria-label="出生年份加 10 年"
          onClick={() => stepYear(10)}
          disabled={yearValid && yearNum >= maxYear}
        >
          +10 年
        </button>
      </div>
      <div className="birthday-md-row">
        <select
          name="birthday_month"
          autoComplete="bday-month"
          aria-label="出生月份"
          required={required}
          value={parts.month}
          onChange={(e) => commit({ ...parts, month: e.target.value })}
        >
          <option value="">月份</option>
          {Array.from({ length: maxSelectableMonth }, (_, i) => {
            const m = String(i + 1).padStart(2, '0')
            return (
              <option key={m} value={m}>
                {i + 1} 月
              </option>
            )
          })}
        </select>
        <select
          name="birthday_day"
          autoComplete="bday-day"
          aria-label="出生日期"
          required={required}
          value={parts.day}
          onChange={(e) => commit({ ...parts, day: e.target.value })}
        >
          <option value="">日期</option>
          {Array.from({ length: maxSelectableDay }, (_, i) => {
            const d = String(i + 1).padStart(2, '0')
            return (
              <option key={d} value={d}>
                {i + 1} 日
              </option>
            )
          })}
        </select>
      </div>
      {hintMessage ? (
        <p role="alert" id="birthday-error" className="birthday-error">
          {hintMessage}
        </p>
      ) : (
        <small id="birthday-hint" className="birthday-hint">
          可直接輸入 4 碼西元年，或按 ±10 年快速切換（預設基準 {baseYear}）
        </small>
      )}
    </fieldset>
  )
}
