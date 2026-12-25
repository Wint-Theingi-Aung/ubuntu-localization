'use client'

import { useEffect, useRef, useState } from 'react'
import { useI18n } from '@/lib/i18n'

type TerminalExample = 'a' | 'b'

const COMMAND = 'do-release-upgrade'
const TYPE_MIN_MS = 55
const TYPE_MAX_MS = 120
const AFTER_COMMAND_MS = 350
const SCENARIO_PAUSE_MS = 2800
const LONG_SCENARIO_PAUSE_MS = 5000
const LOOP_RESET_MS = 700

const SCENARIOS = [
  {
    key: 'dashboard_terminal_a_updates_required',
    fallback: 'အဆင့်မြှင့်တင်ခြင်းမပြုမီ သင့်ထုတ်ဝေမှုအတွက် ရနိုင်သောအပ်ဒိတ်များအားလုံးကို ထည့်သွင်းပါ။',
    lineClass: 'text-[#f2ecef]',
    pauseMs: SCENARIO_PAUSE_MS,
  },
  {
    key: 'dashboard_terminal_a_none',
    fallback: 'ထုတ်ဝေမှုအသစ် မတွေ့ရှိပါ။',
    lineClass: 'text-[#f2ecef]',
    pauseMs: SCENARIO_PAUSE_MS,
  },
  {
    key: 'dashboard_terminal_a_restart_before_upgrade',
    fallback: 'ပြန်လည်စတင်ဖို့လိုအပ်သည့် ပက်ကေ့ဂျ်တစ်ခုကို အပ်ဒိတ်လုပ်ပြီးနောက် သင်သည် ပြန်လည်စတင်ခြင်းမရှိသေးပါ။ ကျေးဇူးပြု၍ အဆင့်မြှင့်တင်ခြင်းမပြုမီ ပြန်လည်စတင်ပါ။',
    lineClass: 'text-[#f6c56a]',
    pauseMs: LONG_SCENARIO_PAUSE_MS,
  },
] as const

function charDelay() {
  return TYPE_MIN_MS + Math.floor(Math.random() * (TYPE_MAX_MS - TYPE_MIN_MS + 1))
}

export default function HeroTerminal() {
  const { t } = useI18n()
  const [terminalExample, setTerminalExample] = useState<TerminalExample>('a')
  const [scenarioIndex, setScenarioIndex] = useState(0)
  const [typed, setTyped] = useState('')
  const [showOutput, setShowOutput] = useState(false)
  const [reduceMotion, setReduceMotion] = useState(false)

  const timers = useRef<Set<number>>(new Set())
  const mounted = useRef(true)

  const clearTimers = () => {
    for (const id of timers.current) window.clearTimeout(id)
    timers.current.clear()
  }

  const schedule = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id)
      if (!mounted.current) return
      fn()
    }, ms)
    timers.current.add(id)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimers()
    }
  }, [])

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => setReduceMotion(mq.matches)
    apply()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', apply)
      return () => mq.removeEventListener('change', apply)
    }
    mq.addListener(apply)
    return () => mq.removeListener(apply)
  }, [])

  useEffect(() => {
    clearTimers()

    if (terminalExample !== 'a' || reduceMotion) {
      // Readable static state: the existing "no new release" output.
      setScenarioIndex(1)
      setTyped(COMMAND)
      setShowOutput(true)
      return
    }

    const runScenario = (index: number, startDelay = 0) => {
      setScenarioIndex(index)
      setTyped('')
      setShowOutput(false)

      const typeNext = (charIndex: number) => {
        if (charIndex >= COMMAND.length) {
          schedule(() => {
            setShowOutput(true)
            schedule(() => {
              setShowOutput(false)
              setTyped('')
              schedule(() => runScenario((index + 1) % SCENARIOS.length), LOOP_RESET_MS)
            }, SCENARIOS[index].pauseMs)
          }, AFTER_COMMAND_MS)
          return
        }

        schedule(() => {
          setTyped(COMMAND.slice(0, charIndex + 1))
          typeNext(charIndex + 1)
        }, charDelay())
      }

      schedule(() => typeNext(0), startDelay)
    }

    runScenario(0, 400)

    return () => {
      clearTimers()
    }
  }, [terminalExample, reduceMotion])

  const scenario = SCENARIOS[scenarioIndex]

  return (
    <div className="rounded-2xl overflow-hidden border border-[#5c3566] bg-[#300a24] shadow-[0_10px_30px_rgba(0,0,0,0.25)]">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[#5c3566]/70 bg-[#2a0a20]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full bg-[#E95420]" aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full bg-[#AEA79F]" aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full bg-[#AEA79F]" aria-hidden="true" />
          <span className="ml-3 text-xs font-mono text-[#d7c9d4] truncate">wint@wint: ~</span>
        </div>
        <div className="flex items-center gap-1 shrink-0" role="tablist" aria-label={t('dashboard_terminal_examples', 'Terminal examples')}>
          <button
            type="button"
            role="tab"
            aria-selected={terminalExample === 'a'}
            aria-controls="terminal-example-a"
            id="terminal-tab-a"
            onClick={() => setTerminalExample('a')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E95420]/70 ${terminalExample === 'a' ? 'bg-[#E95420]/20 text-[#f6e9f4]' : 'text-[#cdbfca] hover:text-[#f6e9f4] hover:bg-white/5'}`}
          >
            {t('dashboard_terminal_tab_a', 'Release check')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={terminalExample === 'b'}
            aria-controls="terminal-example-b"
            id="terminal-tab-b"
            onClick={() => setTerminalExample('b')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E95420]/70 ${terminalExample === 'b' ? 'bg-[#E95420]/20 text-[#f6e9f4]' : 'text-[#cdbfca] hover:text-[#f6e9f4] hover:bg-white/5'}`}
          >
            {t('dashboard_terminal_tab_b', 'Restart notice')}
          </button>
        </div>
      </div>

      <div className="p-5 sm:p-6 font-mono text-[13px] sm:text-sm leading-7 text-[#f2ecef] min-h-[240px] overflow-x-hidden">
        <p className="text-[11px] text-[#c9b8c7] mb-3 font-sans tracking-wide uppercase">
          {terminalExample === 'a'
            ? t('dashboard_terminal_state_a', 'Example state: release check')
            : t('dashboard_terminal_state_b', 'Example state: after-upgrade restart notice')}
        </p>

        {terminalExample === 'a' ? (
          <div id="terminal-example-a" role="tabpanel" aria-labelledby="terminal-tab-a" className="space-y-1 break-words [overflow-wrap:anywhere]">
            <p className="break-words [overflow-wrap:anywhere]">
              <span className="text-[#87d441]">wint@wint</span>
              <span className="text-[#f2ecef]">:</span>
              <span className="text-[#729fcf]">~</span>
              <span className="text-[#f2ecef]">$ </span>
              <span className="text-[#f2ecef]">{typed}</span>
              {!showOutput && <span className="terminal-cursor" aria-hidden="true"></span>}
            </p>
            {showOutput && (
              <>
                <p className="text-[#e6dce4] break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_a_checking', 'Ubuntu အသစ်ထွက်ရှိမှုကို စစ်ဆေးနေခြင်း။')}</p>
                <p className={`${scenario.lineClass} break-words [overflow-wrap:anywhere]`}>{t(scenario.key, scenario.fallback)}</p>
                <p className="break-words [overflow-wrap:anywhere]"><span className="text-[#87d441]">wint@wint</span><span className="text-[#f2ecef]">:</span><span className="text-[#729fcf]">~</span><span className="text-[#f2ecef]">$ </span><span className="terminal-cursor" aria-hidden="true"></span></p>
              </>
            )}
          </div>
        ) : (
          <div id="terminal-example-b" role="tabpanel" aria-labelledby="terminal-tab-b" className="space-y-1 break-words [overflow-wrap:anywhere]">
            <p className="text-[#e6dce4] break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_complete', 'စနစ်အဆင့်မြှင့်တင် ပြီးပါပြီ။')}</p>
            <p className="text-[#f6c56a] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_restart_required', 'ပြန်လည်စတင်ရန် လိုအပ်ပါသည်။')}</p>
            <p className="text-[#e6dce4] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_restart_body', "အဆင့်မြှင့်တင် အပြီးသတ်ရန်အတွက် ပြန်လည်စတင်ရန် လိုအပ်ပါသည်။ 'y' ကို ရွေးချယ်ပါက စနစ် ပြန်လည်စတင်မည်ဖြစ်ပါသည်။")}</p>
            <p className="text-[#f2ecef] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_continue', 'ဆက်ရန် [yN]')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
