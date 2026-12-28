'use client'

import { useEffect, useState } from 'react'

import {
  Users,
  CalendarCheck,
  TrendingUp,
  AlertTriangle,
  Clock,
  ChevronRight,
  ArrowUpRight,
  Flame,
  CreditCard,
  MessageCircle,
  ClipboardCheck,
  Wallet,
} from 'lucide-react'
import { cn, montoCorto, numeroDeWhatsApp } from '@/lib/utils'
import { useData, useStudio } from '@/lib/data-context'
import { TomarAsistencia, useVentanaDeAsistencia } from '@/components/asistencia/tomar-asistencia'
import { fetchResumenPlata, type ResumenPlata } from '@/lib/caja-api'
import { esOferta, hoyISO, settingBool, settingNum, settingText, todayDayIndex } from '@/lib/api'
import { paymentReminderLink } from '../pagos/pagos-page'
import type { PageKey } from '../layout/sidebar'

/** Link de WhatsApp para avisar al alumno lo que dice la alerta. */
function alertReminderLink(message: string, name: string, phone: string): string | null {
  const digits = numeroDeWhatsApp(phone)
  if (!digits) return null
  const text = `¡Hola ${name.split(' ')[0]}! Te escribimos del estudio 🙂 ${message}. Cualquier cosa respondenos por acá.`
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

interface DashboardPageProps {
  onNavigate: (page: PageKey) => void
}

function OccupancyBar({ enrolled, capacity }: { enrolled: number; capacity: number }) {
  const pct = Math.round((enrolled / capacity) * 100)
  const color =
    pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-aviso' : 'bg-exito'
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className={cn('h-full rounded-full transition-all', color)}
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
      <span className="text-xs text-muted-foreground shrink-0 w-12 text-right">
        {enrolled}/{capacity}
      </span>
    </div>
  )
}

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  accent,
  sinAcceso,
}: {
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>
  label: string
  value: string
  sub: string
  accent: string
  /** El rol no tiene permiso: mejor decirlo que mostrar un cero que miente */
  sinAcceso?: boolean
}) {
  if (sinAcceso) {
    return (
      <div className="bg-card rounded-2xl border border-border border-dashed p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground font-medium">{label}</span>
          <div className="w-9 h-9 rounded-xl bg-muted flex items-center justify-center">
            <Icon className="w-5 h-5 text-muted-foreground" />
          </div>
        </div>
        <div>
          <p className="text-base font-semibold text-muted-foreground leading-none">
            Sin acceso
          </p>
          <p className="text-xs text-muted-foreground mt-1.5">
            Tu rol no ve esta información
          </p>
        </div>
      </div>
    )
  }
  return (
    <div className="bg-card rounded-2xl border border-border p-5 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground font-medium">{label}</span>
        <div
          className="w-9 h-9 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: `color-mix(in oklab, ${accent} 10%, transparent)` }}
        >
          <Icon className="w-5 h-5" style={{ color: accent }} />
        </div>
      </div>
      <div>
        <p className="text-3xl font-bold text-foreground leading-none">{value}</p>
        <p className="text-xs text-muted-foreground mt-1.5">{sub}</p>
      </div>
    </div>
  )
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const { canWrite, can } = useData()
  const { students, payments, alerts, monthlyRevenue, classes, denied, settings, memberships, plans } =
    useStudio()
  const sinFinanzas = denied.includes('payments')
  // Tomar asistencia desde "Clases de hoy": es el atajo que usa la
  // profesora cuando entra al sistema con la clase por empezar.
  const [asistenciaDe, setAsistenciaDe] = useState<(typeof classes)[number] | null>(null)
  const puedeMarcarAsistencia = can('reservas.asistencia') || canWrite
  // Las clases de más tarde todavía no se marcan (0085): el botón abre la
  // lista para ver quién viene, y lo dice.
  const ventana = useVentanaDeAsistencia()

  // El bloque de plata: se consulta aparte porque sale de las vistas de
  // caja, no del paquete que trae el resto del tablero.
  const veCaja = can('caja.ver') || can('gastos.ver')

  /**
   * El rol no ve NADA de plata: ni cobros, ni caja, ni gastos.
   *
   * La diferencia con `sinFinanzas` decide qué se muestra, y la regla es
   * ésta: "Sin acceso" está bien cuando el rol podría esperar ver algo —
   * a recepción se le sacó un permiso, o un total quedó incompleto
   * porque falta una parte. Ahí el número no se puede confiar y hay que
   * decirlo, que es lo que la 0013 vino a resolver.
   *
   * Pero cuando el módulo entero no es suyo, media pantalla de "Sin
   * acceso" es ruido sobre cosas que no le importan. Una profesora nunca
   * va a ver plata: no tiene por qué leerlo seis veces.
   */
  const sinPlataDelTodo = sinFinanzas && !veCaja
  const [plata, setPlata] = useState<ResumenPlata | null>(null)
  const baseNeto = settingText(settings, 'tablero_resultado_base', 'cobrado') as
    | 'cobrado'
    | 'devengado'
  const mostrarSaldos = settingBool(settings, 'caja_cuentas_en_tablero', true)

  useEffect(() => {
    if (!veCaja) return
    fetchResumenPlata(baseNeto)
      .then(setPlata)
      .catch(() => setPlata(null))
  }, [veCaja, baseNeto])

  const TODAY_CLASSES = classes
    .filter((c) => c.dayOfWeek === todayDayIndex())
    .sort((a, b) => a.time.localeCompare(b.time))
  const expiringStudents = students.filter((s) => s.membership?.status === 'por vencer')
  // Sin las ofertas de renovación: una cuota que se emitió para que la
  // clienta pueda pagar el mes que viene no es plata que el estudio tenga
  // por cobrar. Contándolas acá, desde el día en que se emite la oferta
  // TODA clienta al día engrosaba "Pagos pendientes" y el total adeudado
  // dejaba de significar deuda.
  const pendingPayments = payments.filter(
    (p) => (p.status === 'pendiente' || p.status === 'vencido') && !esOferta(p)
  )
  const activeMembers = students.filter(
    (s) => s.membership?.status === 'activa' || s.membership?.status === 'por vencer'
  ).length
  const todayTotal = TODAY_CLASSES.reduce((acc, c) => acc + c.enrolled, 0)
  const currentMonth = monthlyRevenue[monthlyRevenue.length - 1]
  const prevMonth = monthlyRevenue[monthlyRevenue.length - 2] ?? currentMonth
  const currentMonthRevenue = currentMonth?.amount ?? 0
  const variacion = prevMonth?.amount
    ? ((currentMonthRevenue - prevMonth.amount) / prevMonth.amount) * 100
    : 0
  // Con coma, como el resto de los números de la pantalla.
  const revenueDiff = `${variacion >= 0 ? '+' : ''}${variacion.toLocaleString('es-AR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}`
  const maxRevenue = Math.max(1, ...monthlyRevenue.map((m) => m.amount))

  // ── Los contadores que pidió el estudio el 15/09, §5 ─────────────────
  //
  // Los cinco se derivan del paquete que el tablero ya tiene en el
  // navegador: ninguno necesita una consulta nueva. Se calculan acá y no
  // en la base por eso, y porque son de HOY — un reporte con rango de
  // fechas sí tendría que ir a una vista, como los de la 0021.

  const hoy = hoyISO()

  // "Lugares disponibles" y "lista de espera": los dos salen de las clases
  // de hoy. Estaban dentro de la barra de ocupación de cada clase, que
  // sirve para mirar una — no para saber cuánto lugar queda en el día.
  const lugaresHoy = TODAY_CLASSES.reduce((a, c) => a + Math.max(0, c.capacity - c.enrolled), 0)
  const esperaHoy = TODAY_CLASSES.reduce((a, c) => a + c.waitlist, 0)

  // "Cobrado hoy". El del mes ya estaba; este es el que mira el mostrador
  // al cerrar. `date` es `paid_date`, o sea el día que entró la plata.
  const cobradoHoy = payments
    .filter((p) => p.status === 'pagado' && p.date === hoy)
    .reduce((a, p) => a + p.amount, 0)

  // "Clientas de prueba": las que hoy están con un plan marcado de prueba.
  // `plans` trae solo los activos, así que un plan dado de baja no cuenta
  // como prueba aunque lo fuera — y es lo correcto: lo que se quiere saber
  // es a quiénes hay que convertir, no la historia.
  const planesPrueba = new Set(plans.filter((p) => p.isTrial).map((p) => p.id))
  const enPrueba = students.filter(
    (s) => s.membership && planesPrueba.has(s.membership.planId) && s.membership.status !== 'vencida'
  ).length

  // "Clientas por recuperar": se les venció hace N días y no volvieron a
  // comprar. El N es el parámetro que el estudio dejó declarado sin código
  // (`recovery_after_days`) — este es el código.
  //
  // Es un contador para llamar por teléfono, no el módulo de seguimiento
  // con estado de contacto que pide la sección 6: ese necesita su propia
  // tabla. Lo que falta está escrito, no insinuado.
  const diasRecupero = settingNum(settings, 'recovery_after_days', 15)
  const limiteRecupero = new Date(`${hoy}T00:00`)
  limiteRecupero.setDate(limiteRecupero.getDate() - diasRecupero)
  const cortePorRecuperar = limiteRecupero.toISOString().slice(0, 10)

  const porRecuperar = students.filter((s) => {
    const suyas = memberships.filter((m) => m.studentId === s.id)
    if (suyas.length === 0) return false
    // La última que tuvo, por fecha de fin. Si esa ya venció hace más de N
    // días, no hay ninguna posterior: por eso alcanza con mirar el máximo.
    const ultima = suyas.reduce((max, m) => (m.endDate > max.endDate ? m : max))
    return ultima.endDate < cortePorRecuperar
  }).length

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      {/* Stats row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          icon={Users}
          label="Clientes activos"
          value={String(activeMembers)}
          sub={`${students.length} clientes totales`}
          accent="var(--primary)"
        />
        <StatCard
          icon={CalendarCheck}
          label="Clases hoy"
          value={String(TODAY_CLASSES.length)}
          sub={`${todayTotal} reservas confirmadas`}
          accent="var(--exito)"
        />
        {(canWrite || sinFinanzas) && !sinPlataDelTodo && (
          <StatCard
            icon={TrendingUp}
            label={sinFinanzas ? 'Ingresos del mes' : `Ingresos ${currentMonth?.month ?? ''}`}
            value={montoCorto(currentMonthRevenue)}
            sub={`${revenueDiff}% vs ${prevMonth?.month ?? 'mes anterior'}`}
            accent="var(--aviso)"
            sinAcceso={sinFinanzas}
          />
        )}
        {(canWrite || sinFinanzas) && !sinPlataDelTodo && (
          <StatCard
            icon={AlertTriangle}
            label="Pagos pendientes"
            value={String(pendingPayments.length)}
            sub={`$${pendingPayments.reduce((a, p) => a + p.amount, 0).toLocaleString('es-AR')} total`}
            accent="var(--destructive)"
            sinAcceso={sinFinanzas}
          />
        )}
      </div>

      {/* Los tres bloques que pidió el estudio el 15/09 (§5): Hoy,
          Comercial y Dinero. El de Dinero ya existía entero abajo; estos
          dos son la mitad que faltaba, y van juntos porque se leen de un
          vistazo — no son cuatro tarjetas más arriba. */}
      <div className="bg-card rounded-2xl border border-border overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-5 divide-x divide-y lg:divide-y-0 divide-border">
          <div className="px-5 py-4">
            <p className="text-xs text-muted-foreground">Lugares libres hoy</p>
            <p className="text-xl font-bold text-foreground tabular-nums mt-1">{lugaresHoy}</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {TODAY_CLASSES.length === 0
                ? 'sin clases hoy'
                : `en ${TODAY_CLASSES.length} clase${TODAY_CLASSES.length === 1 ? '' : 's'}`}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-muted-foreground">En lista de espera</p>
            <p
              className={cn(
                'text-xl font-bold tabular-nums mt-1',
                esperaHoy > 0 ? 'text-aviso-fuerte' : 'text-foreground'
              )}
            >
              {esperaHoy}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {esperaHoy > 0 ? 'esperando un lugar hoy' : 'nadie esperando'}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-muted-foreground">De prueba</p>
            <p className="text-xl font-bold text-foreground tabular-nums mt-1">{enPrueba}</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {enPrueba > 0 ? 'para convertir a plan' : 'ninguna en prueba'}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-muted-foreground">Por recuperar</p>
            <p
              className={cn(
                'text-xl font-bold tabular-nums mt-1',
                porRecuperar > 0 ? 'text-aviso-fuerte' : 'text-foreground'
              )}
            >
              {porRecuperar}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              sin renovar hace {diasRecupero} días
            </p>
          </div>
          {/* Cobrado hoy va acá y no en el bloque de plata de abajo, que es
              del mes: el mostrador lo mira al cerrar el día. Con su
              permiso, como todo lo financiero. */}
          {(canWrite || sinFinanzas) && !sinPlataDelTodo && (
            <div className="px-5 py-4">
              <p className="text-xs text-muted-foreground">Cobrado hoy</p>
              {sinFinanzas ? (
                <p className="text-sm font-semibold text-muted-foreground mt-1">Sin acceso</p>
              ) : (
                <>
                  <p className="text-xl font-bold text-exito-fuerte tabular-nums mt-1">
                    ${Math.round(cobradoHoy).toLocaleString('es-AR')}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {cobradoHoy > 0 ? 'entró hoy' : 'todavía nada'}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bloque de plata: egresos, resultado y dónde está el dinero */}
      {veCaja && plata && (
        <div className="bg-card rounded-2xl border border-border overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 text-primary-fuerte" />
              <h2 className="font-semibold text-foreground text-sm">La plata del mes</h2>
            </div>
            <button
              onClick={() => onNavigate('caja')}
              className="text-xs text-primary-fuerte font-medium hover:underline flex items-center gap-1"
            >
              Ver caja <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {!plata.completo && (
            <p className="px-5 pt-3 text-[11px] text-aviso-fuerte">
              Tu rol no ve una parte de estos números, así que el resultado está incompleto.
            </p>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-border">
            <div className="px-5 py-4">
              <p className="text-xs text-muted-foreground">Entró este mes</p>
              <p className="text-xl font-bold text-exito-fuerte tabular-nums mt-1">
                ${Math.round(plata.ingresosMes).toLocaleString('es-AR')}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-muted-foreground">Salió este mes</p>
              <p className="text-xl font-bold text-destructive-fuerte tabular-nums mt-1">
                ${Math.round(plata.egresosMes).toLocaleString('es-AR')}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {plata.egresosHoy > 0
                  ? `$${Math.round(plata.egresosHoy).toLocaleString('es-AR')} hoy`
                  : 'sin gastos hoy'}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-muted-foreground">Resultado</p>
              <p
                className={cn(
                  'text-xl font-bold tabular-nums mt-1',
                  plata.neto >= 0 ? 'text-foreground' : 'text-destructive-fuerte'
                )}
              >
                ${Math.round(plata.neto).toLocaleString('es-AR')}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {baseNeto === 'cobrado' ? 'cobrado menos pagado' : 'incluye lo que falta pagar'}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-muted-foreground">En el cajón</p>
              <p className="text-xl font-bold text-foreground tabular-nums mt-1">
                $
                {Math.round(
                  plata.saldos.find((c) => c.arquea)?.saldo ?? 0
                ).toLocaleString('es-AR')}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">para arquear</p>
            </div>
          </div>

          {/* Dónde está el resto: cada cuenta con su saldo */}
          {mostrarSaldos && (
            <div className="px-5 py-3.5 border-t border-border flex flex-wrap gap-x-6 gap-y-2">
              {plata.saldos
                .filter((c) => !c.arquea && (c.saldo !== 0 || !c.isSystem))
                .map((c) => (
                  <div key={c.accountId} className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">{c.name}</span>
                    <span
                      className={cn(
                        'text-xs font-semibold tabular-nums',
                        c.isSystem && c.saldo !== 0 ? 'text-aviso-fuerte' : 'text-foreground'
                      )}
                    >
                      ${Math.round(c.saldo).toLocaleString('es-AR')}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Today's classes */}
        <div className="lg:col-span-2 bg-card rounded-2xl border border-border overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-primary-fuerte" />
              <h2 className="font-semibold text-foreground text-sm">Clases de Hoy</h2>
            </div>
            <button
              onClick={() => onNavigate('agenda')}
              className="text-xs text-primary-fuerte font-medium hover:underline flex items-center gap-1"
            >
              Ver agenda <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="divide-y divide-border">
            {TODAY_CLASSES.length === 0 && (
              <div className="px-5 py-10 text-center text-sm text-muted-foreground">
                No hay clases programadas para hoy
              </div>
            )}
            {TODAY_CLASSES.map((cls) => {
              const isFull = cls.enrolled >= cls.capacity
              return (
                <div key={cls.id} className="flex items-center gap-4 px-5 py-3.5">
                  <div
                    className="w-1.5 h-10 rounded-full shrink-0"
                    style={{ backgroundColor: cls.color }}
                  />
                  <div className="w-14 shrink-0">
                    <p className="text-sm font-semibold text-foreground">{cls.time}</p>
                    <p className="text-[11px] text-muted-foreground">{cls.durationMinutes}min</p>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{cls.title}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {cls.teacherName} · {cls.room}
                    </p>
                  </div>
                  <div className="w-32 shrink-0">
                    <OccupancyBar enrolled={cls.enrolled} capacity={cls.capacity} />
                    {isFull && cls.waitlist > 0 && (
                      <p className="text-[10px] text-aviso-fuerte mt-0.5">
                        +{cls.waitlist} en espera
                      </p>
                    )}
                  </div>
                  {isFull && (
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-destructive/10 text-destructive-fuerte">
                      Llena
                    </span>
                  )}
                  {puedeMarcarAsistencia && cls.enrolled > 0 && (
                    <button
                      onClick={() => setAsistenciaDe(cls)}
                      title={
                        ventana.abierta(cls.id, hoy, cls.time)
                          ? undefined
                          : `La asistencia se marca desde ${ventana.cuando(cls.id, hoy, cls.time)}`
                      }
                      className="shrink-0 px-3 py-1.5 rounded-lg border border-primary/40 text-primary-fuerte text-[11px] font-bold hover:bg-primary/5 transition-colors flex items-center gap-1.5"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      {ventana.abierta(cls.id, hoy, cls.time) ? 'Asistencia' : 'Ver lista'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Right column */}
        <div className="flex flex-col gap-4">
          {/* Alerts */}
          <div className="bg-card rounded-2xl border border-border overflow-hidden">
            <div className="flex items-center gap-2 px-5 py-4 border-b border-border">
              <Flame className="w-4 h-4 text-destructive-fuerte" />
              <h2 className="font-semibold text-foreground text-sm">Alertas</h2>
              <span className="ml-auto text-xs font-semibold px-2 py-0.5 rounded-full bg-destructive/10 text-destructive-fuerte">
                {alerts.length}
              </span>
            </div>
            <div className="divide-y divide-border max-h-64 overflow-y-auto">
              {alerts.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  Sin alertas por ahora
                </div>
              )}
              {alerts.map((alert) => {
                const phone = alert.studentId
                  ? students.find((s) => s.id === alert.studentId)?.phone ?? ''
                  : ''
                const waLink = alert.studentName
                  ? alertReminderLink(alert.message, alert.studentName, phone)
                  : null
                return (
                  <div key={alert.id} className="flex items-start gap-3 px-4 py-3">
                    <div
                      className={cn(
                        'w-1.5 h-1.5 rounded-full mt-1.5 shrink-0',
                        alert.type === 'danger' && 'bg-destructive',
                        alert.type === 'warning' && 'bg-aviso',
                        alert.type === 'info' && 'bg-info'
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      {alert.studentName && (
                        <p className="text-xs font-semibold text-foreground truncate">
                          {alert.studentName}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground leading-snug">{alert.message}</p>
                    </div>
                    {canWrite && waLink && (
                      <a
                        href={waLink}
                        target="_blank"
                        rel="noreferrer"
                        title="Avisar por WhatsApp"
                        className="shrink-0 w-6 h-6 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-[#25D366]/15 hover:text-[#25D366] transition-colors"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Expiring memberships */}
          <div className="bg-card rounded-2xl border border-border overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="font-semibold text-foreground text-sm">Por vencer</h2>
              <button
                onClick={() => onNavigate('planes')}
                className="text-xs text-primary-fuerte font-medium hover:underline"
              >
                Ver todas
              </button>
            </div>
            <div className="divide-y divide-border">
              {expiringStudents.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  Ninguna membresía por vencer
                </div>
              )}
              {expiringStudents.map((student) => {
                const m = student.membership!
                return (
                  <div key={m.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="w-7 h-7 rounded-full bg-aviso-suave flex items-center justify-center shrink-0">
                      <span className="text-aviso-fuerte text-xs font-bold">{student.avatar}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-foreground truncate">
                        {student.name}
                      </p>
                      <p className="text-[10px] text-muted-foreground truncate">{m.planName}</p>
                    </div>
                    <p className="text-[11px] font-semibold text-aviso-fuerte shrink-0">
                      {m.endDate}
                    </p>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Los dos de abajo mostraban $0 a quien no ve pagos: la política
          devuelve cero filas y el gráfico los sumaba en cero. Un total
          adeudado de $0 en la pantalla de una profesora no es un dato
          faltante, es una afirmación falsa. */}
      {!sinPlataDelTodo && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Revenue bar chart */}
        <div className="bg-card rounded-2xl border border-border p-5">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="font-semibold text-foreground text-sm">Ingresos mensuales</h2>
              <p className="text-xs text-muted-foreground mt-0.5">Últimos 6 meses</p>
            </div>
            <div className="flex items-center gap-1 text-exito-fuerte text-xs font-semibold bg-exito-suave px-2.5 py-1 rounded-full">
              <ArrowUpRight className="w-3.5 h-3.5" />
              {revenueDiff}%
            </div>
          </div>
          <div className="flex items-end gap-2 h-32">
            {monthlyRevenue.map((m, i) => {
              const isLast = i === monthlyRevenue.length - 1
              const height = (m.amount / maxRevenue) * 100
              return (
                <div key={m.month} className="flex-1 flex flex-col items-center gap-1">
                  <div className="w-full flex flex-col justify-end" style={{ height: '100px' }}>
                    <div
                      className={cn(
                        'w-full rounded-t-lg transition-all',
                        isLast ? 'bg-primary' : 'bg-muted'
                      )}
                      style={{ height: `${height}%` }}
                    />
                  </div>
                  <span
                    className={cn(
                      'text-[10px] font-medium',
                      isLast ? 'text-primary-fuerte' : 'text-muted-foreground'
                    )}
                  >
                    {m.month}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="flex items-center justify-between mt-3 pt-3 border-t border-border">
            <p className="text-xs text-muted-foreground">Total {currentMonth?.month ?? ''}</p>
            <p className="text-sm font-bold text-foreground">
              ${currentMonthRevenue.toLocaleString('es-AR')}
            </p>
          </div>
        </div>

        {/* Pending payments */}
        <div className="bg-card rounded-2xl border border-border overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-primary-fuerte" />
              <h2 className="font-semibold text-foreground text-sm">Pagos pendientes</h2>
            </div>
            <button
              onClick={() => onNavigate('pagos')}
              className="text-xs text-primary-fuerte font-medium hover:underline flex items-center gap-1"
            >
              Ver todos <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="divide-y divide-border overflow-y-auto max-h-56">
            {pendingPayments.map((p) => {
              const phone = students.find((s) => s.id === p.studentId)?.phone ?? ''
              const waLink = paymentReminderLink(p, phone)
              return (
                <div key={p.id} className="flex items-center gap-3 px-5 py-3">
                  <div
                    className={cn(
                      'w-2 h-2 rounded-full shrink-0',
                      p.status === 'vencido' ? 'bg-destructive' : 'bg-aviso'
                    )}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-foreground truncate">{p.studentName}</p>
                    <p className="text-[10px] text-muted-foreground truncate">{p.planName}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-semibold text-foreground">
                      ${p.amount.toLocaleString('es-AR')}
                    </p>
                    <p
                      className={cn(
                        'text-[10px] font-medium',
                        p.status === 'vencido' ? 'text-destructive-fuerte' : 'text-aviso-fuerte'
                      )}
                    >
                      {p.status === 'vencido' ? 'Vencido' : `Vence ${p.dueDate}`}
                    </p>
                  </div>
                  {canWrite && waLink && (
                    <a
                      href={waLink}
                      target="_blank"
                      rel="noreferrer"
                      title="Enviar recordatorio por WhatsApp"
                      className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-[#25D366]/15 hover:text-[#25D366] transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )
            })}
          </div>
          <div className="px-5 py-3 border-t border-border bg-muted/40">
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">Total adeudado</span>
              <span className="text-sm font-bold text-destructive-fuerte">
                ${pendingPayments.reduce((a, p) => a + p.amount, 0).toLocaleString('es-AR')}
              </span>
            </div>
          </div>
        </div>
      </div>
      )}
      {asistenciaDe && (
        <TomarAsistencia
          classId={asistenciaDe.id}
          date={hoyISO()}
          title={asistenciaDe.title}
          time={asistenciaDe.time}
          onClose={() => setAsistenciaDe(null)}
        />
      )}
    </div>
  )
}
