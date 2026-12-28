'use client'

import { useEffect, useState } from 'react'
import {
  CreditCard,
  TrendingUp,
  Search,
  Plus,
  Check,
  X,
  Clock,
  DollarSign,
  Banknote,
  Smartphone,
  Loader2,
  Receipt,
  Link2,
  Copy,
  MessageCircle,
  Wallet,
  Ban,
  RefreshCw,
} from 'lucide-react'
import { cn, montoCorto, numeroDeWhatsApp } from '@/lib/utils'
import { fueraDeLaPromo, textoDeClases, valeConMedio } from '@/lib/promos'
import { useData, useStudio } from '@/lib/data-context'
import { registerPayment, collectPayment, createMpLink, syncMpPayments, anularCobro, anularCuota, addDays, precioConAjuste, precioConPromo, cobroDeLaBase, reglaDelCobro, settingText, esOferta, ofertaYaResuelta, hoyISO, ahoraDelEstudio, promocionesPara, cobrarCuota, type PromoAplicable, type ReglaDelCobro, type QuedaAlAnular, type ResultadoDeAnular } from '@/lib/api'
import type { Payment, PaymentMethod, Student } from '@/lib/types'

type FilterStatus = 'todos' | 'pagado' | 'pendiente' | 'renovacion' | 'vencido'

/**
 * El medio de pago es el `code` del catálogo, no una de cuatro palabras.
 *
 * Hasta acá eran tres uniones de TypeScript y tres objetos de cuatro
 * claves escritos a mano. La 0020 dejó anotado por qué eso bloqueaba todo
 * lo demás: «payments.method sigue con su CHECK de cuatro valores.
 * Cambiarlo por una FK al catálogo es correcto y está pendiente, pero HOY
 * rompería la pantalla de Pagos: METHOD_ICON / METHOD_LABEL /
 * METHOD_COLORS son objetos de cuatro claves escritos a mano y un código
 * desconocido deja el icono en undefined, que en React es una pantalla en
 * blanco. Primero se derivan del catálogo en el front, después la FK, en
 * su propia migración.»
 *
 * Esto es ese "primero". Nada acá indexa un objeto con un código: se
 * busca en el catálogo y hay un valor por defecto para lo que no está, así
 * que un medio nuevo se dibuja solo y uno que ya no exista no rompe la
 * pantalla de una clienta que pagó con él el año pasado.
 */
type Method = string

/**
 * El icono es decoración y el catálogo no guarda ninguno, así que los
 * cuatro conocidos conservan el suyo y el resto usa el genérico. Un medio
 * nuevo se ve bien desde el primer día sin que nadie cargue nada.
 */
const ICONO_CONOCIDO: Record<string, React.ComponentType<{ className?: string }>> = {
  efectivo: Banknote,
  transferencia: Smartphone,
  tarjeta: CreditCard,
  mercadopago: Wallet,
}

export function iconoDeMedio(code: string | null | undefined): React.ComponentType<{ className?: string }> {
  return (code && ICONO_CONOCIDO[code]) || DollarSign
}

/**
 * El nombre lo pone el estudio desde Configuración, así que sale del
 * catálogo. Si el código no está —un medio borrado, o la migración del
 * catálogo sin correr— se muestra el código crudo: feo, pero cierto, y
 * mucho mejor que un `undefined` en la fila de un cobro real.
 */
export function nombreDeMedio(code: string | null | undefined, medios: PaymentMethod[]): string {
  if (!code) return '—'
  return medios.find((m) => m.code === code)?.name ?? code
}

/** El `T00:00` evita que un ISO suelto se lea como UTC y muestre el día anterior. */
const fechaCorta = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString('es-AR')

/** Link de WhatsApp con el mensaje de cobranza —o de renovación— ya escrito. */
export function paymentReminderLink(payment: Payment, phone: string): string | null {
  // Con el 549 puesto: sin él, un 381… de diez dígitos iba a Serbia.
  const digits = numeroDeWhatsApp(phone)
  if (!digits) return null
  const firstName = payment.studentName.split(' ')[0]
  const monto = `$${payment.amount.toLocaleString('es-AR')}`
  const oferta = esOferta(payment)
  // A una oferta de renovación no se le reclama nada: todavía no debe. Con
  // un solo texto para las dos cosas, a la clienta al día le llegaba
  // "tenés pendiente el pago" por el mes que recién le estamos ofreciendo.
  //
  // "No perder la prioridad" y no "conservar tus días y horarios": el turno
  // fijo no existe en el sistema —una reserva es una fila por clase y
  // fecha, no un derecho recurrente— así que conservarlos no se lo puede
  // prometer nadie. La prioridad sí es del estudio, es la palabra que usó
  // ("pierde la prioridad sobre sus dias y horarios fijos"), y es lo mismo
  // que dicen los mails del proceso diario.
  const cuerpo = oferta
    ? `Ya podés renovar ${payment.planName} (${monto}). ` +
      `Tenés hasta el ${fechaCorta(payment.dueDate)} para renovar y no perder la prioridad en tus días y horarios.`
    : `Te recordamos que tenés pendiente el pago de ${payment.planName} (${monto}).`
  const text =
    `¡Hola ${firstName}! Te escribimos del estudio 🙂 ` +
    cuerpo +
    (payment.mpLink
      ? ` Podés ${oferta ? 'renovar' : 'abonarlo'} con este link: ${payment.mpLink}`
      : '') +
    ` ¡Gracias!`
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

/**
 * El color de la barra de "cobrado por medio". Los cuatro de siempre
 * mantienen el suyo —el celeste de Mercado Pago es el de su marca— y un
 * medio nuevo toma uno de la paleta por su posición, de forma estable: el
 * mismo medio siempre el mismo color, sin guardar nada.
 */
const COLOR_CONOCIDO: Record<string, string> = {
  transferencia: '#9AA08C',
  efectivo: '#B79B72',
  tarjeta: '#847164',
  mercadopago: '#009EE3',
}

const PALETA_MEDIOS = ['#7D9B76', '#C4735A', '#D4A854', '#9B6E8E', '#5E8FA8', '#B8956A']

function colorDeMedio(code: string, indice: number): string {
  return COLOR_CONOCIDO[code] ?? PALETA_MEDIOS[indice % PALETA_MEDIOS.length]
}

function PaymentStatusBadge({ pago }: { pago: Payment }) {
  const { status } = pago
  // La oferta se pregunta antes que el estado, porque sin pagar es
  // 'pendiente' igual que una deuda y de las dos es la única que no se le
  // puede reclamar: cobra un período que todavía no existe. En celeste,
  // que en el resto del sistema es el color del período que no arrancó.
  if (esOferta(pago)) {
    return (
      <span
        title="Cuota del período siguiente. Todavía no es deuda: el período nuevo se crea cuando se cobra."
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-info-suave text-info-fuerte"
      >
        <RefreshCw className="w-3 h-3" /> Renovación
      </span>
    )
  }
  if (status === 'pagado') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-exito-suave text-exito-fuerte">
        <Check className="w-3 h-3" /> Pagado
      </span>
    )
  }
  if (status === 'pendiente') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-aviso-suave text-aviso-fuerte">
        <Clock className="w-3 h-3" /> Pendiente
      </span>
    )
  }
  if (status === 'anulado') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-muted text-muted-foreground line-through">
        Anulado
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-destructive-suave text-destructive-fuerte">
      <X className="w-3 h-3" /> Vencido
    </span>
  )
}

/**
 * Los medios que se cobran a mano: activos y manuales.
 *
 * `isManual = false` es Mercado Pago, que lo acredita la integración y no
 * se elige desde el mostrador — la misma regla que estaba escrita a mano
 * en `MANUAL_METHODS`, ahora leída de donde el estudio la configura.
 *
 * Hoy esto devuelve exactamente Efectivo, Transferencia y Tarjeta: las
 * mismas tres de siempre. La diferencia es que cuando el estudio agregue
 * Débito, aparece solo.
 */
export function mediosParaCobrar(medios: PaymentMethod[]): PaymentMethod[] {
  return medios
    .filter((m) => m.active && m.isManual)
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

/**
 * Exportado para el alta: cobrar dentro del alta no puede significar una
 * segunda lista de medios de pago. Es el mismo catálogo, con el mismo
 * cartel cuando no hay ninguno.
 */
export function MethodPicker({ value, onChange }: { value: Method | null; onChange: (m: Method) => void }) {
  const { data } = useData()
  const medios = mediosParaCobrar(data?.paymentMethods ?? [])

  // Sin medios no hay cobro posible, y el motivo importa: puede ser que el
  // estudio los apagó a todos, o que quien mira no tiene permiso sobre el
  // catálogo —y una tabla sin permiso devuelve cero filas, no un error—.
  // Antes esto era imposible porque la lista estaba en el código; ahora
  // que sale de la base, callar dejaría tres botones que no están sin
  // ninguna explicación.
  if (medios.length === 0) {
    return (
      <p className="text-xs text-aviso-fuerte bg-aviso-suave rounded-xl px-3 py-2.5">
        No hay medios de pago para cobrar a mano. Se cargan en Configuración → Medios de pago.
      </p>
    )
  }

  return (
    <div className={cn('grid gap-2', medios.length >= 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3')}>
      {medios.map((m) => {
        const Icon = iconoDeMedio(m.code)
        return (
          <button
            key={m.code}
            type="button"
            onClick={() => onChange(m.code)}
            className={cn(
              'flex flex-col items-center gap-1.5 py-3 rounded-xl border text-xs font-medium transition-all',
              value === m.code
                ? 'border-primary bg-primary/5 text-primary-fuerte'
                : 'border-border text-muted-foreground hover:border-primary/40'
            )}
          >
            <Icon className="w-4 h-4" />
            <span className="text-center leading-tight">{m.name}</span>
          </button>
        )
      })}
    </div>
  )
}

function ReceiptSuccess({
  receiptNumber,
  cobrado,
  onClose,
}: {
  receiptNumber: number
  /** Lo que la base cobró de verdad, no lo que la pantalla anticipó. */
  cobrado?: number | null
  onClose: () => void
}) {
  return (
    <div className="px-6 py-8 flex flex-col items-center text-center">
      <div className="w-14 h-14 rounded-full bg-exito-suave flex items-center justify-center mb-4">
        <Receipt className="w-6 h-6 text-exito-fuerte" />
      </div>
      <h3 className="text-base font-bold text-foreground mb-1">Pago registrado</h3>
      <p className="text-sm text-muted-foreground mb-1">Comprobante generado automáticamente</p>
      <p className={cn('text-2xl font-bold text-foreground', cobrado == null ? 'mb-6' : 'mb-1')}>
        N° {String(receiptNumber).padStart(8, '0')}
      </p>
      {cobrado != null && (
        <p className="text-sm text-muted-foreground mb-6">
          Se cobraron <strong className="text-foreground">${cobrado.toLocaleString('es-AR')}</strong>
        </p>
      )}
      <button
        onClick={onClose}
        className="px-8 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity"
      >
        Listo
      </button>
    </div>
  )
}

/**
 * Exportados para que Agenda los use tal cual (§1 del pedido del 15/09):
 * resolver una clienta sin salir de Agenda no puede significar una
 * segunda implementación del cobro. El ajuste por medio de pago y el
 * redondeo viven acá una sola vez — si se copiaran, el mismo acto
 * comercial daría dos números según por qué pantalla se entrara, que es
 * exactamente el bug que estos dos modales ya tuvieron una vez.
 */
export function RegistrarPagoModal({
  onClose,
  student: preseleccionado,
}: {
  onClose: () => void
  /** Desde Agenda ya se sabe quién es: preseleccionarlo ahorra el paso. */
  student?: Student
}) {
  const { refresh } = useData()
  const { students, plans, payments, memberships, paymentMethods, settings } = useStudio()

  const [studentId, setStudentId] = useState(preseleccionado?.id ?? '')
  /** La cuota que se eligió saldar desde el aviso de abajo: el modal pasa a ser el de cobrarla. */
  const [cuota, setCuota] = useState<Payment | null>(null)
  // Con el cliente ya elegido se arranca con su plan cargado, que es lo
  // mismo que hace `applyPlanDefaults` cuando se lo elige a mano.
  const [concept, setConcept] = useState(preseleccionado?.membership?.planName ?? '')
  const [amount, setAmount] = useState(
    preseleccionado?.membership ? String(preseleccionado.membership.price) : ''
  )
  const [method, setMethod] = useState<Method | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receiptNumber, setReceiptNumber] = useState<number | null>(null)
  /**
   * Con una cuota abierta, guardar pide un segundo paso. El aviso de
   * arriba existía desde el 25/09 y el 01/10 igual se cargó por acá la
   * transferencia de una cuota pendiente: la cuota quedó como deuda con
   * la plata ya entrada. Un cartel se pasa de largo; un "¿es por otra
   * cosa?" con el botón de cobrar la cuota al lado, no.
   */
  const [confirmandoAparte, setConfirmandoAparte] = useState(false)

  const selectedStudent = students.find((s) => s.id === studentId)

  /**
   * Lo que ese cliente tiene sin cobrar: deudas y ofertas de renovación.
   *
   * Este formulario crea un cobro suelto y no salda nada. Con una cuota
   * abierta, cobrar por acá dejaba la plata entrada y la deuda igual de
   * pendiente —con mail de cobranza incluido—, y una oferta cobrada así
   * no creaba el período nuevo. Por eso, si hay algo abierto, se dice
   * arriba de todo y se ofrece cobrarlo por el camino que sí lo salda.
   *
   * Sin las ofertas ya resueltas: cobrarlas no crea nada y el mes se
   * pagaría dos veces (ver `ofertaYaResuelta`).
   */
  const abiertas = studentId
    ? payments
        .filter(
          (p) =>
            p.studentId === studentId &&
            (p.status === 'pendiente' || p.status === 'vencido') &&
            !(esOferta(p) && ofertaYaResuelta(p, memberships))
        )
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    : []

  // El mismo ajuste que aplica Cobrar. Sin esto, el mismo acto comercial
  // daba dos números distintos según por qué botón se entrara: cobrar una
  // deuda en efectivo descontaba 5% y registrar el pago a mano no, y la
  // diferencia solo aparecía al cerrar el mes.
  const deLista = Number(amount) || 0
  const ajuste = method
    ? (paymentMethods.find((m) => m.code === method)?.ajustePct ?? 0)
    : 0
  const aCobrar = ajuste === 0
    ? deLista
    : precioConAjuste(deLista, ajuste, settingText(settings, 'price_rounding', 'cincuenta'))

  // La cuota que más se parece a lo que se está por cobrar: mismo concepto
  // o mismo monto. Es la que se ofrece cobrar en la confirmación.
  const parecida =
    abiertas.find(
      (p) =>
        (!!p.planName && p.planName.trim().toLowerCase() === concept.trim().toLowerCase()) ||
        p.amount === deLista
    ) ?? abiertas[0]

  const applyPlanDefaults = (id: string) => {
    setConfirmandoAparte(false)
    setStudentId(id)
    const student = students.find((s) => s.id === id)
    if (student?.membership) {
      setConcept(student.membership.planName)
      setAmount(String(student.membership.price))
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!studentId || !method) return
    if (abiertas.length > 0 && !confirmandoAparte) {
      setConfirmandoAparte(true)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const n = await registerPayment({
        studentId,
        membershipId: selectedStudent?.membership?.id,
        concept: concept || 'Pago',
        amount: aCobrar,
        method,
        precioLista: deLista,
      })
      await refresh()
      setReceiptNumber(n)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar el pago')
      setSaving(false)
    }
  }

  const inputClass =
    'w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary transition-colors'
  const labelClass =
    'text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block'

  // El mismo modal que abre el "Cobrar" de la fila, con la misma salida:
  // así cobrar la cuota desde acá es exactamente cobrarla desde Pagos.
  if (cuota) return <CobrarModal payment={cuota} onClose={onClose} />

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl w-full max-w-md border border-border overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {receiptNumber !== null ? (
          <ReceiptSuccess receiptNumber={receiptNumber} onClose={onClose} />
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
              {/* "Otro cobro" y no "Registrar pago": con ese nombre era el
                  botón obvio para cobrarle a quien viene a pagar su cuota,
                  y es justo lo que este formulario no hace. */}
              <div className="min-w-0">
                <h2 className="text-base font-bold text-foreground">Otro cobro</h2>
                <p className="text-[11px] text-muted-foreground">
                  Algo que no figura como cuota. No salda ninguna ni renueva el plan.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-4 overflow-y-auto">
              <div>
                <label className={labelClass}>Cliente *</label>
                <select
                  value={studentId}
                  onChange={(e) => applyPlanDefaults(e.target.value)}
                  required
                  className={inputClass}
                >
                  <option value="">Seleccionar cliente...</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              {abiertas.length > 0 && (
                <div className="rounded-xl border border-aviso/50 bg-aviso-suave px-3 py-2.5 space-y-2">
                  <p className="text-xs font-semibold text-aviso-fuerte">
                    {abiertas.length === 1
                      ? 'Tiene una cuota sin cobrar.'
                      : `Tiene ${abiertas.length} cuotas sin cobrar.`}{' '}
                    Si viene a pagar eso, cobralo desde acá: un cobro suelto la deja pendiente.
                  </p>
                  {/* El monto y la fecha van aparte del concepto, que es lo
                      único que se corta: con dos cuotas del mismo plan, la
                      fecha es lo que dice cuál es cuál. */}
                  {abiertas.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-aviso-fuerte min-w-0 flex-1">
                        <span className="block truncate">{p.planName || 'Cuota'}</span>
                        <span className="block tabular-nums">
                          ${p.amount.toLocaleString('es-AR')} ·{' '}
                          {esOferta(p)
                            ? `renovar hasta el ${fechaCorta(p.dueDate)}`
                            : p.dueDate < hoyISO()
                              ? `vencida el ${fechaCorta(p.dueDate)}`
                              : `vence el ${fechaCorta(p.dueDate)}`}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setCuota(p)}
                        className="shrink-0 px-2.5 py-1 rounded-lg bg-aviso-fuerte text-background text-[11px] font-semibold hover:opacity-90 transition-opacity"
                      >
                        Cobrar esta
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className={labelClass}>Concepto</label>
                <input
                  value={concept}
                  onChange={(e) => setConcept(e.target.value)}
                  placeholder="Ej: Reformer Premium"
                  list="conceptos"
                  className={inputClass}
                />
                <datalist id="conceptos">
                  {plans.map((p) => (
                    <option key={p.id} value={p.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className={labelClass}>Monto ($) *</label>
                <input
                  type="number"
                  min="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  placeholder="32000"
                  className={inputClass}
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  El precio de lista. Si el medio de pago tiene descuento o
                  recargo, se aplica abajo.
                </p>
              </div>

              <div>
                <label className={labelClass}>Método de pago *</label>
                <MethodPicker value={method} onChange={setMethod} />
                {/* Mismo criterio que el modal de cobrar una cuota: el
                    ajuste del medio no puede quedar en letra chica. Acá
                    además el número de arriba lo escribe quien cobra, así
                    que ver los dos juntos —lo que puso y lo que se cobra—
                    es lo que evita el "¿y esto de dónde salió?". */}
                {aCobrar !== deLista && (
                  <div
                    className={cn(
                      'mt-2 rounded-xl px-3 py-2.5',
                      aCobrar < deLista
                        ? 'bg-exito-suave text-exito-fuerte'
                        : 'bg-aviso-suave text-aviso-fuerte'
                    )}
                  >
                    <p className="text-sm font-bold tabular-nums">
                      <span className="text-muted-foreground line-through font-normal mr-2">
                        ${deLista.toLocaleString('es-AR')}
                      </span>
                      ${aCobrar.toLocaleString('es-AR')}
                    </p>
                    <p className="text-xs font-semibold mt-0.5">
                      {aCobrar < deLista ? '−' : '+'}
                      {Math.abs(ajuste).toLocaleString('es-AR')}%{' '}
                      {aCobrar < deLista ? 'de descuento' : 'de recargo'} por{' '}
                      {nombreDeMedio(method, paymentMethods).toLowerCase()}
                    </p>
                  </div>
                )}
              </div>

              {error && (
                <p className="text-sm text-destructive-fuerte bg-destructive/10 rounded-xl px-3 py-2">{error}</p>
              )}
            </div>

            {confirmandoAparte && parecida ? (
              <div className="px-6 py-4 border-t border-border shrink-0 space-y-3 bg-aviso-suave">
                <p className="text-sm text-foreground">
                  <strong>Este cobro no salda la cuota.</strong> {selectedStudent?.name ?? 'Esta persona'}{' '}
                  va a seguir debiendo {parecida.planName || 'la cuota'} de $
                  {parecida.amount.toLocaleString('es-AR')}
                  {esOferta(parecida) ? ', y el plan no se renueva' : ''}. Si viene a pagar eso, cobrá la
                  cuota.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    onClick={() => setCuota(parecida)}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity"
                  >
                    Cobrar la cuota
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 py-2.5 rounded-xl border border-border bg-card text-sm font-semibold text-foreground hover:bg-muted transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
                  >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    Sí, es otra cosa
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmandoAparte(false)}
                  className="w-full text-xs text-muted-foreground underline hover:text-foreground"
                >
                  Volver
                </button>
              </div>
            ) : (
              <div className="flex gap-3 px-6 py-4 border-t border-border shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-muted-foreground hover:bg-muted transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving || !studentId || !method}
                  className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {abiertas.length > 0 ? 'Cobrar aparte' : 'Cobrar'}
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  )
}

export function CobrarModal({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const { refresh } = useData()
  const { paymentMethods, settings, memberships, classes, reservations, turnosFijos } = useStudio()
  /**
   * Una oferta de renovación cuyo período ya existe por otro camino (el
   * mostrador lo asignó con "Renovar"). La base la cobra igual pero no
   * crea nada (0041): sólo le deja una nota al pago, y el mes queda
   * cobrado dos veces. La guarda va acá y no en cada botón porque este
   * modal es por donde pasan todos: la fila de Pagos, el panel de la
   * Agenda y el "Cobrar esta" del cobro suelto.
   */
  const yaResuelta = esOferta(payment) && ofertaYaResuelta(payment, memberships)
  const [method, setMethod] = useState<Method | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receiptNumber, setReceiptNumber] = useState<number | null>(null)
  const [cobrado, setCobrado] = useState<number | null>(null)

  // Qué promociones le sirven a ESTA cuota. La pregunta la contesta la
  // base con la misma función que después valida el cobro: si acá dijera
  // otra cosa, el mostrador le prometería a la clienta un descuento que
  // el cobro le va a negar.
  const [promos, setPromos] = useState<PromoAplicable[]>([])
  const [codigo, setCodigo] = useState('')
  useEffect(() => {
    promocionesPara(payment.id)
      .then(setPromos)
      // Sin la 0079 la función no existe y no hay promociones: el cobro
      // sigue andando con el ajuste del medio, como antes.
      .catch(() => setPromos([]))
  }, [payment.id])

  // Con qué regla combina la base la promo con el medio: la de la 0086
  // (el recargo va encima) o, mientras no corra, la de la 0079 (la promo
  // lo reemplaza). `undefined` mientras se pregunta; `null` si no se pudo
  // saber.
  const [regla, setRegla] = useState<ReglaDelCobro | null | undefined>(undefined)
  useEffect(() => {
    let vivo = true
    reglaDelCobro().then((r) => {
      if (vivo) setRegla(r)
    })
    return () => {
      vivo = false
    }
  }, [])

  // La automática es la que se aplica sola, sin que nadie la pida. Si hay
  // más de una gana la que más descuenta, que es lo que hace la base.
  //
  // Una promo de un solo medio (0098) no se prueba con otro: la base la
  // descarta en la automática y rechaza el cupón.
  const automaticas = promos.filter((p) => !p.codigo && valeConMedio(p, method))
  const cupones = promos.filter((p) => p.codigo)
  const cuponEscrito = codigo.trim()
    ? cupones.find((p) => p.codigo === codigo.trim().toUpperCase())
    : undefined
  const cuponEscritoYNoSirve = codigo.trim().length > 0 && !cuponEscrito
  const cuponConOtroMedio = !!cuponEscrito && !valeConMedio(cuponEscrito, method)
  const cupon = cuponConOtroMedio ? undefined : cuponEscrito
  const mediosDelCupon = (cuponEscrito?.medios ?? [])
    .map((c) => nombreDeMedio(c, paymentMethods).toLowerCase())
    .join(' o ')

  const redondeo = settingText(settings, 'price_rounding', 'cincuenta')

  // El precio de lista es el que quedó en la deuda; el medio de pago lo
  // ajusta (efectivo −5%, tarjeta +25%). Mientras no se elige medio, se
  // muestra el de lista.
  const ajuste = method
    ? (paymentMethods.find((m) => m.code === method)?.ajustePct ?? 0)
    : 0

  // La mejor automática es la que deja el precio más bajo, que es la mejor
  // en cualquier medio: el recargo multiplica a todas por igual.
  const automatica =
    automaticas.length > 0
      ? automaticas.reduce((mejor, p) =>
          precioConPromo(payment.amount, p.tipo, p.valor, redondeo) <
          precioConPromo(payment.amount, mejor.tipo, mejor.valor, redondeo)
            ? p
            : mejor
        )
      : undefined

  // La cuenta y la elección son las de la base, con su regla
  // (lib/precios.ts). El cupón escrito se prueba primero; si no le gana
  // al medio, la automática. El recargo del medio va encima del precio con
  // la promo; el descuento del medio no se suma, y si es igual o mayor
  // que la promo, la promo no se aplica y no gasta el uso. Siempre con el
  // redondeo: la base redondea aunque el medio no tenga ajuste.
  const cobro = cobroDeLaBase(payment.amount, ajuste, cupon, automatica, redondeo, regla ?? 'respeta_recargo')
  const precio = cobro.precio
  const promoElegida = cobro.aplicada ?? undefined
  // Mientras no se sepa la regla, si las dos dan distinto —el monto o la
  // promo que se usa— no hay nada que se pueda prometer.
  const conLaOtra = cobroDeLaBase(payment.amount, ajuste, cupon, automatica, redondeo, 'reemplaza')
  const incierto =
    (regla === null || regla === undefined) &&
    (conLaOtra.precio.cobrado !== precio.cobrado || conLaOtra.aplicada?.id !== cobro.aplicada?.id)
  const aCobrar = precio.cobrado
  const diferencia = aCobrar - payment.amount
  const medio = method ? nombreDeMedio(method, paymentMethods).toLowerCase() : ''

  // Una promo con horarios (0098) ata el plan a sus clases, y el cobro no
  // pasa si ya tiene algo afuera. Se dice antes de cobrar, con lo que la
  // pantalla tiene: la que decide es la base.
  const clasesDeLaPromo = !incierto && promoElegida ? promoElegida.clases : []
  const { fecha: hoyDelEstudio, hora: horaDelEstudio } = ahoraDelEstudio()
  const fueraDeLaPromoAhora =
    clasesDeLaPromo.length > 0
      ? fueraDeLaPromo({
          clases: clasesDeLaPromo,
          studentId: payment.studentId,
          membershipId: payment.membershipId || null,
          reservas: reservations,
          turnos: turnosFijos,
          hoy: hoyDelEstudio,
          ahora: horaDelEstudio,
        })
      : []

  const handleSubmit = async () => {
    if (!method) return
    setSaving(true)
    setError(null)
    try {
      // El monto lo decide la base, no este navegador: acá viaja el medio
      // y el cupón, y vuelve lo que efectivamente se cobró. Antes se
      // mandaba el número calculado en pantalla, que con promociones y
      // topes de uso ya no se puede hacer cumplir.
      const r = await cobrarCuota(payment.id, method, cupon ? cupon.codigo : null)
      await refresh()
      setCobrado(r.cobrado)
      setReceiptNumber(r.comprobante)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo registrar el cobro'
      // Si la 0079 todavía no corrió, se cobra como se cobraba. Sin
      // promociones, pero se cobra: el mostrador no puede quedar sin poder
      // cobrar porque falte una migración.
      if (msg.includes('migración 0079')) {
        try {
          const n = await collectPayment(payment.id, method, aCobrar)
          await refresh()
          setCobrado(aCobrar)
          setReceiptNumber(n)
          return
        } catch (err2) {
          setError(err2 instanceof Error ? err2.message : msg)
          setSaving(false)
          return
        }
      }
      setError(msg)
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl w-full max-w-sm border border-border max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {receiptNumber !== null ? (
          <ReceiptSuccess receiptNumber={receiptNumber} cobrado={cobrado} onClose={onClose} />
        ) : (
          <>
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="text-base font-bold text-foreground">Cobrar pago</h2>
              <button
                onClick={onClose}
                className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-4">
              <div className="bg-muted rounded-xl p-4">
                <p className="text-sm font-semibold text-foreground">{payment.studentName}</p>
                <p className="text-xs text-muted-foreground">{payment.planName}</p>
                {/* POR QUÉ ESE NÚMERO Y NO EL DE LA CUOTA.
                    El monto que se cobra ya viene con el ajuste del medio
                    —efectivo tiene descuento, tarjeta recargo— y eso estaba
                    dicho en 11px y en gris, debajo del número. Matías cobró
                    $80.750 sobre una cuota de $85.000 y no encontró de dónde
                    salía la diferencia: "solo aparece el monto".

                    Ahora el precio de lista va tachado al lado del que se
                    cobra, y el ajuste en su propio recuadro con color: verde
                    si baja, ámbar si sube. Es la misma información, puesta
                    donde no se pueda pasar por alto — quien cobra tiene que
                    poder explicárselo a la clienta que tiene enfrente. */}
                <div className="flex items-baseline gap-2 mt-2 flex-wrap">
                  {diferencia !== 0 && !incierto && (
                    <span className="text-base text-muted-foreground line-through tabular-nums">
                      ${payment.amount.toLocaleString('es-AR')}
                    </span>
                  )}
                  <span className="text-2xl font-bold text-foreground tabular-nums">
                    {incierto ? 'A confirmar' : `$${aCobrar.toLocaleString('es-AR')}`}
                  </span>
                </div>
                {incierto && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    No se pudo confirmar con la base cómo se combina la promo con el ajuste
                    por pagar con {medio}. El monto cobrado sale en el comprobante.
                  </p>
                )}
                {/* LA PROMO Y EL MEDIO, CADA UNO EN SU RECUADRO (0086).
                    Con tarjeta la promo baja la cuota y el recargo sube
                    lo que queda: $70.000 → $63.000 → $78.750. En un solo
                    renglón, "paga $8.750 más" al lado del nombre de una
                    promo no se entiende; separados, cada número se explica
                    solo y suma lo que dice el total. */}
                {!incierto && promoElegida ? (
                  <>
                    <p className="text-xs font-semibold mt-2 rounded-lg px-2.5 py-1.5 inline-block bg-exito-suave text-exito-fuerte">
                      {promoElegida.nombre}
                      {promoElegida.codigo && (
                        <span className="font-mono ml-1.5 opacity-80">{promoElegida.codigo}</span>
                      )}
                      <span className="block font-normal opacity-80">
                        {precio.recargo > 0 && precio.conPromo !== null
                          ? `Baja la cuota a $${precio.conPromo.toLocaleString('es-AR')}: $${precio.descuento.toLocaleString('es-AR')} menos que el precio de lista`
                          : `Paga $${precio.descuento.toLocaleString('es-AR')} menos que el precio de lista`}
                        {regla === 'reemplaza'
                          ? ajuste !== 0 && ', y la promoción reemplaza al ajuste del medio'
                          : ajuste < 0 && `. El descuento por ${medio} no se suma: queda el mayor, que es el de la promo`}
                      </span>
                      {/* La cuota reabierta trae la promo del cobro que se
                          anuló (0083), y la base se la aplica aunque ya no
                          esté en su ventana: sin decirlo, parece un error. */}
                      {payment.promocionId === promoElegida.id && (
                        <span className="block font-normal opacity-80 mt-0.5">
                          Es la del cobro que se anuló: se respeta aunque ya no esté vigente.
                        </span>
                      )}
                    </p>
                    {precio.recargo > 0 && (
                      <p className="text-xs font-semibold mt-2 rounded-lg px-2.5 py-1.5 inline-block bg-aviso-suave text-aviso-fuerte">
                        +{ajuste.toLocaleString('es-AR')}% de recargo por pagar con {medio}
                        <span className="block font-normal opacity-80">
                          Va encima del precio con la promo: suma ${precio.recargo.toLocaleString('es-AR')}
                        </span>
                      </p>
                    )}
                  </>
                ) : !incierto && (
                  <>
                    {diferencia !== 0 && ajuste !== 0 && (
                      <p
                        className={cn(
                          'text-xs font-semibold mt-2 rounded-lg px-2.5 py-1.5 inline-block',
                          diferencia < 0
                            ? 'bg-exito-suave text-exito-fuerte'
                            : 'bg-aviso-suave text-aviso-fuerte'
                        )}
                      >
                        {diferencia < 0 ? '−' : '+'}
                        {Math.abs(ajuste).toLocaleString('es-AR')}%{' '}
                        {diferencia < 0 ? 'de descuento' : 'de recargo'} por pagar con {medio}
                        <span className="block font-normal opacity-80">
                          Paga ${Math.abs(diferencia).toLocaleString('es-AR')}{' '}
                          {diferencia < 0 ? 'menos' : 'más'} que el precio de lista
                        </span>
                      </p>
                    )}
                    {/* La base redondea siempre, también sin ajuste: una
                        cuota que no es múltiplo del redondeo cambia igual. */}
                    {diferencia !== 0 && ajuste === 0 && (
                      <p className="text-[11px] text-muted-foreground mt-1">
                        Redondeado con el criterio de Configuración.
                      </p>
                    )}
                  </>
                )}
                {/* Las promos que se probaron y no ganan (0086). Sin
                    decirlo, quien cobra cree que se olvidó de aplicarlas;
                    y a quien trajo un cupón le conviene saber que lo
                    conserva. Si el cupón no gana, entra la automática. */}
                {!incierto &&
                  cobro.sinAplicar.map((p) => (
                    <p key={p.id} className="text-[11px] text-muted-foreground mt-1.5">
                      {p.codigo ? 'El cupón ' : 'La promo '}
                      <span className="font-semibold text-foreground">{p.nombre}</span>{' '}
                      no se aplica:{' '}
                      {ajuste < 0
                        ? `pagando con ${medio} el descuento del medio es igual o mayor, y no se suman.`
                        : 'no cambia el precio de esta cuota.'}
                      {p.codigo &&
                        (promoElegida
                          ? ` En su lugar va ${promoElegida.nombre}, y el cupón queda sin usar.`
                          : ' Queda sin usar.')}
                    </p>
                  ))}
              </div>

              {clasesDeLaPromo.length > 0 && (
                <div
                  className={cn(
                    'rounded-xl border px-4 py-3 text-[11px] space-y-1',
                    fueraDeLaPromoAhora.length > 0
                      ? 'border-aviso/50 bg-aviso-suave text-aviso-fuerte'
                      : 'border-info/40 bg-info-suave text-info-fuerte'
                  )}
                >
                  <p className="font-semibold">Con {promoElegida?.nombre}, el plan es sólo para sus horarios.</p>
                  <p>{textoDeClases(clasesDeLaPromo, classes) || 'Las clases de la promo ya no están en la grilla.'}</p>
                  <p>Desde la app no va a poder reservar otras clases; desde el mostrador sí se la puede anotar.</p>
                  {fueraDeLaPromoAhora.length > 0 && (
                    <p className="font-semibold pt-1">
                      Antes de cobrar hay que cambiar lo que tiene en otros horarios:{' '}
                      {fueraDeLaPromoAhora.join('; ')}. Si no, el cobro no pasa.
                    </p>
                  )}
                </div>
              )}

              {/* Cobrar una renovación no es cobrar una deuda: es lo que
                  crea el período. Conviene decirlo acá, que es donde
                  alguien duda de si le está cobrando dos veces el mes. */}
              {yaResuelta ? (
                <div className="rounded-xl border border-aviso/50 bg-aviso-suave px-4 py-3 text-[11px] text-aviso-fuerte space-y-1">
                  <p className="font-semibold">Esta renovación ya está resuelta: no la cobres.</p>
                  <p>
                    El período siguiente ya está asignado y tiene su propia cuota. Cobrar esta no
                    crea nada y le cobraría el mes dos veces. El proceso diario la anula sola.
                  </p>
                </div>
              ) : esOferta(payment) && (
                <div className="rounded-xl border border-info/40 bg-info-suave px-4 py-3 text-[11px] text-info-fuerte space-y-1">
                  <p className="font-semibold">Es la renovación del período siguiente.</p>
                  <p>
                    El período nuevo lo crea este cobro: si la membresía en curso todavía no
                    venció, arranca cuando esa termina; si ya venció, arranca hoy.
                  </p>
                </div>
              )}

              {/* El campo aparece solo si hay algún cupón que esta cuota
                  podría usar. Ofrecerlo siempre sería invitar a probar
                  códigos que no existen. */}
              {cupones.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
                    Cupón
                  </p>
                  <input
                    value={codigo}
                    onChange={(e) => setCodigo(e.target.value)}
                    placeholder="Si trae un código, escribilo"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-sm text-foreground uppercase placeholder:normal-case placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  {cuponEscritoYNoSirve && (
                    <p className="text-[11px] text-aviso-fuerte mt-1.5">
                      Ese código no se puede usar en esta cuota: puede estar
                      vencido, agotado o ser de otro plan.
                    </p>
                  )}
                  {cuponConOtroMedio && (
                    <p className="text-[11px] text-aviso-fuerte mt-1.5">
                      El código {cuponEscrito?.codigo} vale sólo pagando con {mediosDelCupon}.
                      Elegí ese medio, o borrá el código para cobrar sin la promo.
                    </p>
                  )}
                  {cupon?.usosRestantes != null && (
                    <p className="text-[11px] text-muted-foreground mt-1.5">
                      Quedan {cupon.usosRestantes} {cupon.usosRestantes === 1 ? 'uso' : 'usos'}.
                    </p>
                  )}
                </div>
              )}

              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
                  Método de pago
                </p>
                <MethodPicker value={method} onChange={setMethod} />
              </div>

              {error && (
                <p className="text-sm text-destructive-fuerte bg-destructive/10 rounded-xl px-3 py-2">{error}</p>
              )}
            </div>

            <div className="flex gap-3 px-6 py-4 border-t border-border">
              <button
                onClick={onClose}
                className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-muted-foreground hover:bg-muted transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={handleSubmit}
                disabled={!method || saving || cuponEscritoYNoSirve || cuponConOtroMedio || yaResuelta}
                className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Confirmar cobro
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function MpLinkModal({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const { refresh } = useData()
  const { students } = useStudio()
  const [link, setLink] = useState<string | null>(payment.mpLink ?? null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const student = students.find((s) => s.id === payment.studentId)

  useEffect(() => {
    if (link) return
    createMpLink(payment.id)
      .then(async (l) => {
        setLink(l)
        await refresh()
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'No se pudo generar el link'))
  }, [link, payment.id, refresh])

  const copy = async () => {
    if (!link) return
    await navigator.clipboard.writeText(link)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const waHref = (() => {
    if (!link || !student?.phone) return null
    const digits = numeroDeWhatsApp(student.phone)
    if (!digits) return null
    const firstName = student.name.split(' ')[0]
    const text = `Hola ${firstName}! Te paso el link para abonar ${payment.planName} ($${payment.amount.toLocaleString('es-AR')}): ${link}`
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
  })()

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl w-full max-w-md border border-border max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div>
            <h2 className="text-base font-bold text-foreground">Link de pago</h2>
            <p className="text-xs text-muted-foreground">
              {payment.studentName} · {payment.planName} · ${payment.amount.toLocaleString('es-AR')}
            </p>
            {/* Con el plazo cumplido la oferta sigue viva hasta que el
                proceso diario la anula, así que el modal se abre igual:
                decirle "puede pagarla hasta el 21" un 23 sería falso. */}
            {esOferta(payment) && (
              <p className="text-[11px] text-info-fuerte mt-0.5">
                {payment.dueDate < hoyISO()
                  ? `Renovación · el plazo venció el ${fechaCorta(payment.dueDate)}`
                  : `Renovación · puede pagarla hasta el ${fechaCorta(payment.dueDate)}`}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-3">
          {error ? (
            <p className="text-sm text-destructive-fuerte bg-destructive/10 rounded-xl px-3 py-2">{error}</p>
          ) : !link ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Generando link en Mercado Pago...
            </div>
          ) : (
            <>
              <div className="bg-muted rounded-xl px-3 py-2.5 text-xs font-mono text-foreground break-all select-all">
                {link}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={copy}
                  className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-foreground hover:bg-muted transition-colors flex items-center justify-center gap-2"
                >
                  <Copy className="w-4 h-4" />
                  {copied ? '¡Copiado!' : 'Copiar link'}
                </button>
                {waHref && (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 py-2.5 rounded-xl bg-[#25D366] text-white text-sm font-semibold hover:opacity-90 transition-opacity flex items-center justify-center gap-2"
                  >
                    <MessageCircle className="w-4 h-4" />
                    WhatsApp
                  </a>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Cuando el cliente pague, el sistema lo acredita automáticamente y genera el
                comprobante (se actualiza al abrir esta pantalla).
                {esOferta(payment) && ' Con ese pago acreditado se crea el período nuevo.'}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * El concepto sin el " — renovación" del final y sin mayúsculas: la cuota
 * de una renovación y un cobro suelto del mismo plan se llaman igual para
 * quien los lee, y eso es lo que el aviso de abajo necesita comparar.
 */
const conceptoBase = (c: string) => c.replace(/ — renovación$/, '').trim().toLowerCase()
const comprobante = (n: number | null | undefined) => `#${String(n ?? 0).padStart(6, '0')}`

interface OpcionDeAnular {
  valor: QuedaAlAnular
  titulo: string
  detalle: React.ReactNode
  /** Por qué no se puede, dicho antes de que la base lo rechace. */
  bloqueo?: string | null
}

function AnularCobroModal({
  pago,
  onClose,
  onAnulado,
}: {
  pago: Payment
  onClose: () => void
  onAnulado: () => void
}) {
  const { refresh, can, canWrite, permisosReady } = useData()
  const { memberships, reservations, payments } = useStudio()
  const [motivo, setMotivo] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hecho, setHecho] = useState<ResultadoDeAnular | null>(null)
  const [deshecha, setDeshecha] = useState(false)

  // QUÉ CASO ES, que es lo que decide qué se puede elegir. La base decide
  // igual (0083); esto es para no ofrecer lo que va a rechazar.
  const esRenovacion = !!pago.renuevaMembresiaId
  const periodo = pago.membershipId
    ? memberships.find((m) => m.id === pago.membershipId)
    : undefined
  const sinOpciones: string | null =
    esRenovacion && !pago.membershipId
      ? 'Este cobro de renovación no llegó a crear ningún período: al anularlo no queda nada pendiente.'
      : pago.reservaId
        ? 'Es una clase suelta: al anularlo no queda nada pendiente, y la reserva sigue como está.'
        : !esRenovacion && pago.origen === 'suelto'
          ? 'Se cargó como "Otro cobro": no saldó ninguna cuota, así que al anularlo no queda nada pendiente.'
          : !pago.membershipId
            ? 'No está colgado de ningún período: al anularlo no queda nada pendiente.'
            : periodo?.status === 'cancelada'
              ? 'El período de este cobro está cancelado: al anularlo no queda nada pendiente.'
              : null

  // Una cuota vuelve a deber de entrada: es deshacer el cobro, que es lo
  // que casi siempre se quiere (el medio equivocado, la plata que no
  // entró). Una renovación NO arranca con nada elegido: las tres salidas
  // son razonables y cada una deja algo distinto —una deuda, un período
  // sin deuda o ningún período—, así que la elige quien sabe qué pasó.
  const [queda, setQueda] = useState<QuedaAlAnular | null>(
    sinOpciones ? 'nada' : esRenovacion ? null : 'debe'
  )

  // El monto con que reabre, con la misma regla que la base: el precio de
  // lista del cobro; si no lo tiene (antes de la 0079), el del período,
  // salvo que lo haya creado una renovación, que guarda ahí lo cobrado.
  const periodoDeRenovacion =
    !!periodo && payments.some((p) => p.membershipId === periodo.id && !!p.renuevaMembresiaId)
  const deLista =
    pago.precioLista ??
    (!esRenovacion && periodo && !periodoDeRenovacion && periodo.price > 0
      ? periodo.price
      : pago.amount)
  const conAjuste = deLista !== pago.amount
  const hoy = hoyISO()
  const rango = periodo ? ` del ${fechaCorta(periodo.startDate)} al ${fechaCorta(periodo.endDate)}` : ''

  // Otra cuota cobrada del mismo período: la base no va a reabrir.
  const otraCuotaPaga = periodo
    ? payments.find(
        (p) =>
          p.id !== pago.id &&
          p.membershipId === periodo.id &&
          p.status === 'pagado' &&
          p.origen !== 'suelto'
      )
    : undefined
  // Un "Otro cobro" del mismo nombre: es el doble cobro de verdad, y el
  // que hay que anular es ése. Anulando la cuota, la base la reabre —la
  // suelta no salda nada— y queda una deuda por un mes que entró dos veces.
  const sueltaParecida = !sinOpciones
    ? payments.find(
        (p) =>
          p.id !== pago.id &&
          p.studentId === pago.studentId &&
          p.status === 'pagado' &&
          p.origen === 'suelto' &&
          conceptoBase(p.planName) === conceptoBase(pago.planName)
      )
    : undefined

  // Deshacer la renovación: las mismas condiciones que va a mirar la base.
  const puedeBorrar = permisosReady ? can('membresias.eliminar') : canWrite
  const reservasDelPeriodo = periodo
    ? reservations.filter((r) => r.membershipId === periodo.id).length
    : 0
  const otrasDelPeriodo = periodo
    ? payments.filter(
        (p) =>
          p.id !== pago.id &&
          p.status !== 'anulado' &&
          (p.membershipId === periodo.id || p.renuevaMembresiaId === periodo.id)
      ).length
    : 0
  const bloqueoDeshacer = !puedeBorrar
    ? 'Borra el período, y eso pide el permiso de eliminar membresías.'
    : (periodo?.classesUsed ?? 0) > 0
      ? `El período ya tiene ${periodo!.classesUsed} clase${periodo!.classesUsed === 1 ? '' : 's'} usada${periodo!.classesUsed === 1 ? '' : 's'}.`
      : reservasDelPeriodo > 0
        ? `El período ya tiene ${reservasDelPeriodo} reserva${reservasDelPeriodo === 1 ? '' : 's'} hecha${reservasDelPeriodo === 1 ? '' : 's'} contra él.`
        : otrasDelPeriodo > 0
          ? 'El período ya tiene otras cuotas o cobros.'
          : null
  const renovada = esRenovacion
    ? memberships.find((m) => m.id === pago.renuevaMembresiaId)
    : undefined
  const limiteOferta = renovada ? addDays(renovada.endDate, 1) : null

  const opciones: OpcionDeAnular[] = sinOpciones
    ? []
    : esRenovacion
      ? [
          {
            valor: 'renovacion',
            titulo: 'Deshacer la renovación',
            detalle: (
              <>
                Se borra el período{rango} que creó este cobro
                {limiteOferta && limiteOferta >= hoy
                  ? `, y vuelve a tener la oferta de renovación hasta el ${fechaCorta(limiteOferta)}. `
                  : limiteOferta
                    ? `. La oferta vencía el ${fechaCorta(limiteOferta)}, así que no se le vuelve a ofrecer. `
                    : '. '}
                Para cuando se le cobró a otra clienta o decidió no renovar.
              </>
            ),
            bloqueo: bloqueoDeshacer,
          },
          {
            valor: 'debe',
            titulo: 'Vuelve a deber',
            detalle: (
              <>
                El período{rango} sigue asignado y queda debiendo su cuota de{' '}
                <span className="font-semibold text-foreground">${deLista.toLocaleString('es-AR')}</span>
                {pago.promocionId && ', con la promoción con que se había cobrado'}. Para el medio
                equivocado o la plata que no entró.
              </>
            ),
          },
          {
            valor: 'nada',
            titulo: 'No queda debiendo',
            detalle: <>El período{rango} sigue asignado, sin deuda.</>,
          },
        ]
      : [
          {
            valor: 'debe',
            titulo: 'Vuelve a deber la cuota',
            detalle: (
              <>
                Queda una cuota pendiente de{' '}
                <span className="font-semibold text-foreground">${deLista.toLocaleString('es-AR')}</span>
                {conAjuste && ', el precio de lista: el ajuste del medio se calcula de nuevo al cobrarla'}
                .
                {pago.promocionId &&
                  ' Conserva la promoción con que se había cobrado, aunque ya no esté vigente.'}{' '}
                Para el medio equivocado o la plata que no entró.
                {otraCuotaPaga && (
                  <span className="block mt-1 text-aviso-fuerte">
                    Este período también figura pago con el comprobante{' '}
                    {comprobante(otraCuotaPaga.receiptNumber)}, así que no se va a reabrir.
                  </span>
                )}
              </>
            ),
          },
          {
            valor: 'nada',
            titulo: 'No queda debiendo',
            detalle: (
              <>
                Para cuando lo que no correspondía era la cuota, como un plan mal cargado. El
                período sigue asignado; si tampoco va, cancelalo o deshacelo desde su ficha.
              </>
            ),
          },
        ]

  const confirmar = async () => {
    if (!motivo.trim()) {
      setError('Escribí por qué se anula')
      return
    }
    if (!queda) {
      setError('Elegí qué queda después de anular')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const r = await anularCobro(pago.id, motivo, queda, pago.amount, pago.receiptNumber)
      await refresh()
      setHecho(r)
      setSaving(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anular')
      setSaving(false)
    }
  }

  // "Deshacer" de la cuota recién reabierta. Es la salida del error más
  // probable de este modal —dejar prendido "vuelve a deber" cuando no
  // correspondía—, y sin esto la gemela quedaba para siempre como deuda.
  const deshacerCuota = async () => {
    if (!hecho?.cuotaNueva) return
    setSaving(true)
    setError(null)
    try {
      await anularCuota(
        hecho.cuotaNueva,
        `No correspondía reabrirla al anular el comprobante ${comprobante(hecho.comprobante)}`
      )
      await refresh()
      setDeshecha(true)
      setSaving(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo deshacer')
      setSaving(false)
    }
  }

  // Lo que hizo la base, dicho. Puede no haber hecho lo que se pidió —el
  // mes sigue pago con otra cuota, ya tenía una pendiente— y cerrar el
  // modal sin decirlo haría creer que la deuda está.
  if (hecho) {
    return (
      <div className="fixed inset-0 z-50 bg-foreground/20 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={onAnulado}>
        <div
          className="bg-card w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-5 py-4 border-b border-border">
            <h2 className="text-base font-bold text-foreground">Cobro anulado</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {pago.studentName} · ${hecho.anulado.toLocaleString('es-AR')} dejan de contar como plata entrada
            </p>
          </div>
          <div className="px-5 py-4 space-y-3 text-sm text-foreground">
            {deshecha ? (
              <p>La cuota reabierta se anuló: no queda debiendo nada por este cobro.</p>
            ) : hecho.queda === 'debe' && hecho.debe != null ? (
              <>
                <p>
                  Vuelve a deber <strong>${hecho.debe.toLocaleString('es-AR')}</strong>
                  {hecho.vence ? <>, con vencimiento el {fechaCorta(hecho.vence)}</> : null}. La cuota
                  ya está en Pagos para cobrarla de nuevo.
                </p>
                {hecho.promo && (
                  <p className="text-xs text-exito-fuerte bg-exito-suave rounded-xl px-3 py-2.5">
                    Conserva la promoción <strong>{hecho.promo}</strong>: al cobrarla se aplica aunque
                    ya no esté vigente.
                  </p>
                )}
              </>
            ) : hecho.queda === 'renovacion' ? (
              <>
                <p>
                  Se deshizo la renovación
                  {hecho.periodoDesde && hecho.periodoHasta
                    ? `: se borró el período del ${fechaCorta(hecho.periodoDesde)} al ${fechaCorta(hecho.periodoHasta)}`
                    : ''}
                  .
                  {hecho.cuotaNueva && hecho.vence
                    ? ` Vuelve a tener la oferta de renovación hasta el ${fechaCorta(hecho.vence)}; si no la toma, se anula sola.`
                    : ''}
                </p>
                {hecho.aviso && (
                  <p className="text-xs text-aviso-fuerte bg-aviso-suave rounded-xl px-3 py-2.5">
                    {hecho.aviso}
                  </p>
                )}
              </>
            ) : hecho.aviso ? (
              <p className="text-xs text-aviso-fuerte bg-aviso-suave rounded-xl px-3 py-2.5">
                No se reabrió la deuda. {hecho.aviso}
              </p>
            ) : (
              <p>
                No queda debiendo nada por este cobro.
                {pago.membershipId &&
                  pago.origen !== 'suelto' &&
                  ' El período sigue asignado: si tampoco corresponde, cancelalo o deshacelo desde su ficha.'}
              </p>
            )}
            {error && <p className="text-xs text-destructive-fuerte">{error}</p>}
          </div>
          <div className="px-5 py-4 border-t border-border flex gap-2">
            {hecho.queda === 'debe' && hecho.cuotaNueva && !deshecha && (
              <button
                onClick={deshacerCuota}
                disabled={saving}
                className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-muted-foreground disabled:opacity-40 flex items-center justify-center gap-2"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                No correspondía: deshacerla
              </button>
            )}
            <button
              onClick={onAnulado}
              disabled={saving}
              className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
            >
              Listo
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-50 bg-foreground/20 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={onClose}>
      <div
        className="bg-card w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-border">
          <h2 className="text-base font-bold text-foreground">Anular cobro</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {pago.studentName} · ${pago.amount.toLocaleString('es-AR')}
            {pago.receiptNumber ? ` · comprobante ${comprobante(pago.receiptNumber)}` : ''}
          </p>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* Decir qué pasa, antes de que pase */}
          <div className="rounded-xl bg-muted/50 px-4 py-3 text-xs text-foreground/80 space-y-1.5">
            <p>El cobro deja de contar como plata entrada y baja el saldo de su cuenta.</p>
            <p>No se borra: queda tachado, con el motivo y el comprobante que ya se emitió.</p>
            <p>
              Si ese día ya se arqueó, <strong>el cierre firmado no cambia</strong>: dice lo que se
              contó y sigue siendo cierto. Lo que haya que devolver se registra hoy, desde Caja.
            </p>
          </div>

          {sueltaParecida && (
            <p className="text-xs text-aviso-fuerte bg-aviso-suave rounded-xl px-3 py-2.5">
              También tiene un &quot;Otro cobro&quot; de {sueltaParecida.planName} del{' '}
              {fechaCorta(sueltaParecida.date || sueltaParecida.dueDate)} (
              {comprobante(sueltaParecida.receiptNumber)}). Si lo que pasó es que se cobró dos veces,
              el que hay que anular es ése: no toca ninguna cuota.
            </p>
          )}

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              ¿Por qué se anula?
            </label>
            <input
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              autoFocus
              placeholder="Ej: se cargó con el medio equivocado"
              className="w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
            />
          </div>

          {sinOpciones ? (
            <p className="text-xs text-muted-foreground rounded-xl border border-border px-3.5 py-3">
              {sinOpciones}
            </p>
          ) : (
            <fieldset className="space-y-2">
              <legend className="block text-xs font-semibold text-foreground mb-1.5">
                ¿Qué queda después?
              </legend>
              {opciones.map((o) => (
                <label
                  key={o.valor}
                  className={cn(
                    'flex items-start gap-2.5 rounded-xl border px-3.5 py-3',
                    o.bloqueo ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
                    queda === o.valor ? 'border-primary bg-primary/5' : 'border-border'
                  )}
                >
                  <input
                    type="radio"
                    name="queda"
                    checked={queda === o.valor}
                    disabled={!!o.bloqueo}
                    onChange={() => setQueda(o.valor)}
                    className="mt-0.5 w-4 h-4 accent-[var(--color-primary)]"
                  />
                  <span className="min-w-0">
                    <span className="text-sm font-semibold text-foreground">{o.titulo}</span>
                    <span className="block text-[11px] text-muted-foreground mt-1">{o.detalle}</span>
                    {o.bloqueo && (
                      <span className="block text-[11px] text-aviso-fuerte mt-1">
                        No se puede: {o.bloqueo}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </fieldset>
          )}

          {error && <p className="text-xs text-destructive-fuerte">{error}</p>}
        </div>

        <div className="px-5 py-4 border-t border-border flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-muted-foreground">
            Cancelar
          </button>
          <button
            onClick={confirmar}
            disabled={saving || !queda}
            className="flex-1 py-2.5 rounded-xl bg-destructive text-destructive-foreground text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Anular
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Anular una cuota que nunca se cobró (0083). Hasta acá la única salida
 * era cancelar el período entero, y una cuota reabierta por error quedaba
 * como deuda para siempre, con su mail de cobranza.
 */
function AnularCuotaModal({ pago, onClose }: { pago: Payment; onClose: () => void }) {
  const { refresh } = useData()
  const [motivo, setMotivo] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirmar = async () => {
    if (!motivo.trim()) {
      setError('Escribí por qué se anula')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await anularCuota(pago.id, motivo)
      await refresh()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anular')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-foreground/20 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={onClose}>
      <div
        className="bg-card w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-border">
          <h2 className="text-base font-bold text-foreground">Anular cuota</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {pago.studentName} · {pago.planName} · ${pago.amount.toLocaleString('es-AR')} · vence el{' '}
            {fechaCorta(pago.dueDate)}
          </p>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div className="rounded-xl bg-muted/50 px-4 py-3 text-xs text-foreground/80 space-y-1.5">
            <p>
              Deja de figurar como deuda: sale de Pendientes, del portal de la clienta y de los avisos
              de cobranza.
            </p>
            <p>No hay plata que devolver, porque nunca se cobró. Queda tachada, con el motivo.</p>
            {pago.membershipId && (
              <p>El período sigue asignado: si tampoco corresponde, cancelalo o deshacelo desde su ficha.</p>
            )}
            {pago.mpLink && (
              <p className="text-aviso-fuerte">
                El link de Mercado Pago que se le mandó sigue andando: si lo paga igual, esa plata no
                se asienta sola.
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              ¿Por qué se anula?
            </label>
            <input
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              autoFocus
              placeholder="Ej: se reabrió por error"
              className="w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground outline-none focus:border-primary"
            />
          </div>

          {error && <p className="text-xs text-destructive-fuerte">{error}</p>}
        </div>

        <div className="px-5 py-4 border-t border-border flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-muted-foreground">
            Cancelar
          </button>
          <button
            onClick={confirmar}
            disabled={saving}
            className="flex-1 py-2.5 rounded-xl bg-destructive text-destructive-foreground text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Anular
          </button>
        </div>
      </div>
    </div>
  )
}

export function PagosPage() {
  const { refresh, canWrite, can } = useData()
  const { payments: PAYMENTS, monthlyRevenue, mpConfigured, students, paymentMethods } = useStudio()
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('todos')
  const [showRegistrar, setShowRegistrar] = useState(false)
  const [collectingPayment, setCollectingPayment] = useState<Payment | null>(null)
  const [linkPayment, setLinkPayment] = useState<Payment | null>(null)
  const [anulando, setAnulando] = useState<Payment | null>(null)
  const [anulandoCuota, setAnulandoCuota] = useState<Payment | null>(null)
  const puedeAnular = can('pagos.anular') || canWrite
  const [syncMsg, setSyncMsg] = useState<string | null>(null)

  // Al abrir Pagos, acredita los links de MP que ya fueron pagados
  useEffect(() => {
    if (!mpConfigured || !canWrite) return
    syncMpPayments()
      .then(async (updated) => {
        if (updated > 0) {
          await refresh()
          setSyncMsg(
            updated === 1
              ? 'Se acreditó 1 pago de Mercado Pago'
              : `Se acreditaron ${updated} pagos de Mercado Pago`
          )
        }
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Las ofertas de renovación sin cobrar, aparte de la deuda.
  //
  // Son cuotas del período que viene, emitidas antes de que venza el
  // actual (0041), y la clienta no las debe: si no las paga, el período no
  // se crea y la oferta se anula sola. Sumadas a "Pendientes", ese total
  // dejaba de significar plata a cobrar desde el día que se emite la
  // primera —toda clienta al día figuraba con una— y es justo el número
  // que el estudio mira para saber cuánto tiene por cobrar.
  //
  // Mientras la 0041 no haya corrido no hay ninguna: `esOferta` da false
  // sin la columna y todo se cuenta como se contaba hasta hoy.
  const ofertas = PAYMENTS.filter((p) => esOferta(p))
  const pendientes = PAYMENTS.filter((p) => p.status === 'pendiente' && !esOferta(p))
  const montoOfertas = ofertas.reduce((a, p) => a + p.amount, 0)

  // EL ORDEN DE LA LISTA.
  //
  // Hasta hoy era el de la consulta —`due_date` descendente— y por eso
  // arriba de todo aparecía una cuota ANULADA del 17/09: vencía en
  // octubre, y el vencimiento dice cuándo hay que pagar algo, no cuándo
  // pasó algo. Los dos cobros reales del día quedaban 2° y 5°, separados
  // por anuladas.
  //
  // Y son dos preguntas distintas según qué esté mirando quien filtra:
  //
  //   · Todos / Pagado / Anulado -> "¿qué pasó recién?". Lo último arriba.
  //   · Pendiente / Vencido / Renovación -> "¿a quién hay que ir a
  //     buscar?". Lo más urgente arriba, que es lo más viejo.
  //
  // Un orden único deja siempre una de las dos mal: por fecha de cobro,
  // las pendientes —que no tienen— caen todas juntas al fondo; por
  // vencimiento descendente, la deuda más atrasada queda última, que es
  // exactamente la que hay que reclamar primero. Por eso el orden lo
  // decide el filtro, y la pantalla lo dice en voz alta debajo: un orden
  // que cambia solo y no se anuncia se lee como desorden, que es el
  // problema que esto viene a resolver.
  const porUrgencia =
    filterStatus === 'pendiente' || filterStatus === 'vencido' || filterStatus === 'renovacion'

  // Qué fecha representa a cada fila cuando la pregunta es "qué pasó".
  // El instante y no el día: dos cobros del mismo día son indistinguibles
  // por el día, y ahí volvía el desorden en chiquito.
  const cuandoPaso = (p: Payment) => p.paidAt ?? p.createdAt ?? p.dueDate

  const filtered = PAYMENTS.filter((p) => {
    const matchSearch =
      search === '' || p.studentName.toLowerCase().includes(search.toLowerCase())
    const matchStatus =
      filterStatus === 'todos'
        ? true
        : filterStatus === 'renovacion'
        ? esOferta(p)
        : filterStatus === 'pendiente'
        ? p.status === 'pendiente' && !esOferta(p)
        : p.status === filterStatus
    return matchSearch && matchStatus
  })
  // Copia antes de ordenar: `filter` ya devuelve una nueva, pero dejarlo
  // dicho evita que mañana alguien ordene PAYMENTS en su lugar y le mueva
  // la lista a las otras pantallas que derivan del mismo paquete.
  const ordenados = [...filtered].sort((a, b) => {
    if (porUrgencia) {
      // Ascendente: la que vence antes va arriba.
      return a.dueDate.localeCompare(b.dueDate) || a.studentName.localeCompare(b.studentName)
    }
    return (
      cuandoPaso(b).localeCompare(cuandoPaso(a)) ||
      // EL EMPATE NO ES UN CASO RARO, ES EL NORMAL.
      //
      // `created_at` sale de now(), que en Postgres es el instante de la
      // TRANSACCIÓN: un insert de varias filas les pone a todas el mismo
      // valor, hasta el microsegundo. Y el proceso diario emite las cuotas
      // de renovación exactamente así, en tanda — así que el día que
      // renueven ocho clientas, esas ocho empatan.
      //
      // Sin desempate, `sort` es estable y las deja en el orden en que
      // vinieron de la consulta, que es el desorden que esto vino a
      // arreglar. Dentro de la misma tanda manda lo que vence antes, y a
      // igual vencimiento el nombre: alfabético es lo único que sirve
      // cuando alguien busca a una persona en la lista.
      a.dueDate.localeCompare(b.dueDate) ||
      a.studentName.localeCompare(b.studentName)
    )
  })

  const totalPaid = PAYMENTS.filter((p) => p.status === 'pagado').reduce((a, p) => a + p.amount, 0)
  const overdueCount = PAYMENTS.filter((p) => p.status === 'vencido').length
  const currentMonth = monthlyRevenue[monthlyRevenue.length - 1]
  const currentMonthRevenue = currentMonth?.amount ?? 0
  const maxRevenue = Math.max(1, ...monthlyRevenue.map((m) => m.amount))

  // Distribución por método, en PLATA y no en cantidad de pagos: veinte
  // cobros chicos en efectivo y dos transferencias grandes son cosas muy
  // distintas, y contando pagos parecían lo mismo.
  const paidWithMethod = PAYMENTS.filter((p) => p.status === 'pagado' && p.method)
  const totalWithMethod = paidWithMethod.reduce((a, p) => a + p.amount, 0)
  // Las barras salen del catálogo, no de cuatro claves escritas acá. Y se
  // suman también los códigos que el catálogo ya no tiene —un medio dado
  // de baja, o renombrado por otro lado— porque esa plata se cobró: si no
  // entrara en ninguna barra, los porcentajes no cerrarían en 100 y nadie
  // sabría dónde fue a parar.
  const codigosCobrados = new Set(paidWithMethod.map((p) => p.method as string))
  const delCatalogo = [...paymentMethods].sort((a, b) => a.sortOrder - b.sortOrder)
  const sueltos = [...codigosCobrados].filter((c) => !paymentMethods.some((m) => m.code === c))
  const methodDistribution = [
    ...delCatalogo.map((m) => ({ code: m.code, label: m.name })),
    ...sueltos.map((c) => ({ code: c, label: c })),
  ]
    .map((m, i) => {
      const monto = paidWithMethod
        .filter((p) => p.method === m.code)
        .reduce((a, p) => a + p.amount, 0)
      return {
        label: m.label,
        color: colorDeMedio(m.code, i),
        monto,
        pct: totalWithMethod ? Math.round((monto / totalWithMethod) * 100) : 0,
      }
    })
    .sort((a, b) => b.monto - a.monto)

  const tarjetas = [
    {
      icon: TrendingUp,
      label: `Ingresos ${currentMonth?.month ?? ''}`,
      value: montoCorto(currentMonthRevenue),
      // Sale de monthly_revenue, que desde la 0090 suma también las ventas
      // de productos (enteras, con la parte del proveedor). La lista y la
      // distribución por medio de esta pantalla son sólo cobros: el rótulo
      // lo dice para que los números no parezcan no cerrar.
      sub: `$${Math.round(currentMonthRevenue).toLocaleString('es-AR')} · cobros y ventas de productos`,
      color: 'var(--exito)',
    },
    {
      icon: Check,
      label: 'Pagos al día',
      value: String(PAYMENTS.filter((p) => p.status === 'pagado').length),
      sub: `$${totalPaid.toLocaleString('es-AR')}`,
      color: 'var(--exito)',
    },
    {
      icon: Clock,
      label: 'Pendientes',
      value: String(pendientes.length),
      sub: `$${pendientes.reduce((a, p) => a + p.amount, 0).toLocaleString('es-AR')}`,
      color: 'var(--aviso)',
    },
    {
      icon: X,
      label: 'Vencidos',
      value: String(overdueCount),
      sub: `$${PAYMENTS.filter((p) => p.status === 'vencido').reduce((a, p) => a + p.amount, 0).toLocaleString('es-AR')}`,
      color: 'var(--destructive)',
    },
    // La quinta tarjeta aparece solo si hay ofertas: es plata sobre la mesa
    // y hay que poder verla, pero en su propio número y no dentro de la
    // deuda. Sin ofertas —el estado de hoy— la fila queda igual que antes.
    ...(ofertas.length > 0
      ? [
          {
            icon: RefreshCw,
            label: 'Renovaciones',
            value: String(ofertas.length),
            sub: `$${montoOfertas.toLocaleString('es-AR')} · no cuenta como deuda`,
            color: 'var(--info)',
          },
        ]
      : []),
  ]

  return (
    <div className="flex flex-col h-full">
      {/* Stats */}
      <div className="px-6 py-5 border-b border-border bg-card">
        <div
          className={cn(
            'grid grid-cols-2 gap-4',
            ofertas.length > 0 ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
          )}
        >
          {tarjetas.map(({ icon: Icon, label, value, sub, color }) => (
            <div key={label} className="bg-muted rounded-2xl p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-muted-foreground font-medium">{label}</span>
                {/* El tinte se arma con color-mix y no pegando el alfa al
                    final del color: `var(--exito)18` no es CSS válido y el
                    fondo desaparece sin avisar. */}
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center"
                  style={{ backgroundColor: `color-mix(in oklab, ${color} 10%, transparent)` }}
                >
                  <Icon className="w-3.5 h-3.5" style={{ color }} />
                </div>
              </div>
              <p className="text-2xl font-bold text-foreground">{value}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Toolbar */}
      <div className="px-4 md:px-6 py-4 border-b border-border bg-card flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-background text-sm flex-1 min-w-48 max-w-xs">
          <Search className="w-4 h-4 text-muted-foreground shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar cliente..."
            className="flex-1 bg-transparent text-foreground placeholder:text-muted-foreground outline-none text-sm"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {([
            { key: 'todos', label: 'Todos' },
            { key: 'pagado', label: 'Pagado' },
            { key: 'pendiente', label: 'Pendiente' },
            // Con este filtro se llega a las ofertas, que ya no salen por
            // "Pendiente": ahí quedó solo la deuda. Aparece cuando hay
            // alguna, así que sin la 0041 los botones son los de siempre.
            // Y también cuando es el filtro elegido, aunque ya no quede
            // ninguna: cobrar la última refresca la pantalla, y si el chip
            // desaparecía quedaba una lista vacía sin ningún filtro marcado.
            ...(ofertas.length > 0 || filterStatus === 'renovacion'
              ? [{ key: 'renovacion', label: 'Renovaciones' }]
              : []),
            { key: 'vencido', label: 'Vencido' },
          ] as { key: FilterStatus; label: string }[]).map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setFilterStatus(key)}
              className={cn(
                'px-3 py-1 rounded-full text-xs font-medium transition-colors border',
                filterStatus === key
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-muted text-muted-foreground border-border hover:border-primary/30'
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {/* El orden cambia con el filtro, así que se dice. Sin esto, pasar
            de "Todos" a "Vencido" y ver la lista al revés se lee como que
            la pantalla hace cualquier cosa. */}
        <span className="text-[11px] text-muted-foreground w-full sm:w-auto order-last sm:order-none">
          {porUrgencia ? 'Lo que vence antes, arriba' : 'Lo último que pasó, arriba'}
        </span>

        {canWrite && (
          <button
            onClick={() => setShowRegistrar(true)}
            className="ml-auto flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">Otro cobro</span>
          </button>
        )}
      </div>

      {syncMsg && (
        <div className="mx-6 mt-4 px-4 py-2.5 rounded-xl bg-exito-suave text-sm text-exito-fuerte flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          {syncMsg} — comprobante generado automáticamente
        </div>
      )}

      <div className="flex-1 overflow-auto p-4 md:p-6">
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Table */}
          <div className="xl:col-span-2 bg-card rounded-2xl border border-border overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Cliente
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden md:table-cell">
                      Concepto
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Monto
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden sm:table-cell">
                      Vencimiento
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden lg:table-cell">
                      Método
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide hidden lg:table-cell">
                      Comp.
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Estado
                    </th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {ordenados.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="text-center py-12 text-muted-foreground text-sm">
                        No se encontraron pagos
                      </td>
                    </tr>
                  ) : (
                    ordenados.map((p) => {
                      const MethodIcon = iconoDeMedio(p.method)
                      return (
                        <tr key={p.id} className="hover:bg-muted/30 transition-colors">
                          <td className="px-4 py-3">
                            <p className="font-medium text-foreground text-sm">{p.studentName}</p>
                          </td>
                          <td className="px-4 py-3 text-sm text-muted-foreground hidden md:table-cell">
                            {p.planName}
                          </td>
                          <td className="px-4 py-3">
                            <span className="text-sm font-bold text-foreground">
                              ${p.amount.toLocaleString('es-AR')}
                            </span>
                          </td>
                          <td className="px-4 py-3 hidden sm:table-cell">
                            <div>
                              <p className="text-xs text-muted-foreground">{fechaCorta(p.dueDate)}</p>
                              {p.date && (
                                <p className="text-[10px] text-muted-foreground/60">
                                  Pagado {fechaCorta(p.date)}
                                </p>
                              )}
                              {/* En una oferta la fecha no es un vencimiento
                                  de deuda: es el último día para renovar. */}
                              {esOferta(p) && (
                                <p className="text-[10px] text-info-fuerte">Límite para renovar</p>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 hidden lg:table-cell">
                            {p.method ? (
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <MethodIcon className="w-3.5 h-3.5" />
                                {nombreDeMedio(p.method, paymentMethods)}
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground/50">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 hidden lg:table-cell">
                            {p.receiptNumber ? (
                              <span className="text-xs font-mono text-muted-foreground">
                                #{String(p.receiptNumber).padStart(6, '0')}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground/50">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <PaymentStatusBadge pago={p} />
                          </td>
                          {/* Pegada a la derecha: con el panel de ingresos al
                              lado la tabla no entra en una notebook, y los
                              botones —anular la cuota, el link, el WhatsApp—
                              quedaban del borde para afuera, sin que nada
                              dijera que había que deslizar (13/10: "no
                              aparece ese ícono"). */}
                          <td className="px-3 py-3 sticky right-0 bg-card shadow-[-8px_0_8px_-8px_rgb(0_0_0/0.15)]">
                            {/* Un cobro ya hecho se puede anular; el
                                comprobante emitido queda igual. */}
                            {p.status === 'pagado' && puedeAnular && (
                              <button
                                onClick={() => setAnulando(p)}
                                title="Anular este cobro"
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive-fuerte transition-colors"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canWrite && (p.status === 'pendiente' || p.status === 'vencido') && (
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => setCollectingPayment(p)}
                                  className="px-2.5 py-1 rounded-lg bg-primary/10 text-primary-fuerte text-[10px] font-semibold hover:bg-primary/20 transition-colors whitespace-nowrap"
                                >
                                  Cobrar
                                </button>
                                {/* Una cuota que no corresponde cobrar se anula
                                    sin tocar el período (0083). Las ofertas no:
                                    no son deuda y caducan solas. */}
                                {puedeAnular && !esOferta(p) && (
                                  <button
                                    onClick={() => setAnulandoCuota(p)}
                                    title="Anular esta cuota"
                                    className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive-fuerte transition-colors"
                                  >
                                    <Ban className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {mpConfigured && (
                                  <button
                                    onClick={() => setLinkPayment(p)}
                                    title={p.mpLink ? 'Ver link de pago' : 'Generar link de pago (Mercado Pago)'}
                                    className={cn(
                                      'w-7 h-7 rounded-lg flex items-center justify-center transition-colors',
                                      p.mpLink
                                        ? 'bg-[#009EE3]/15 text-[#009EE3] hover:bg-[#009EE3]/25'
                                        : 'text-muted-foreground hover:bg-[#009EE3]/10 hover:text-[#009EE3]'
                                    )}
                                  >
                                    <Link2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {(() => {
                                  const phone = students.find((s) => s.id === p.studentId)?.phone ?? ''
                                  const link = paymentReminderLink(p, phone)
                                  return link ? (
                                    <a
                                      href={link}
                                      target="_blank"
                                      rel="noreferrer"
                                      title="Enviar recordatorio por WhatsApp"
                                      className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-[#25D366]/15 hover:text-[#25D366] transition-colors"
                                    >
                                      <MessageCircle className="w-3.5 h-3.5" />
                                    </a>
                                  ) : null
                                })()}
                              </div>
                            )}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Revenue chart sidebar */}
          <div className="bg-card rounded-2xl border border-border p-5">
            <h3 className="text-sm font-semibold text-foreground mb-1 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-primary-fuerte" />
              Evolución de ingresos
            </h3>
            <p className="text-xs text-muted-foreground mb-5">Últimos 6 meses · cobros y ventas de productos</p>

            <div className="space-y-3">
              {monthlyRevenue.map((m, i) => {
                const isLast = i === monthlyRevenue.length - 1
                const pct = Math.round((m.amount / maxRevenue) * 100)
                return (
                  <div key={m.month}>
                    <div className="flex items-center justify-between mb-1">
                      <span
                        className={cn(
                          'text-xs font-medium',
                          isLast ? 'text-foreground font-semibold' : 'text-muted-foreground'
                        )}
                      >
                        {m.month}
                      </span>
                      <span
                        className={cn(
                          'text-xs font-semibold',
                          isLast ? 'text-primary-fuerte' : 'text-muted-foreground'
                        )}
                      >
                        ${Math.round(m.amount).toLocaleString('es-AR')}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-muted overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          isLast ? 'bg-primary' : 'bg-muted-foreground/30'
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="mt-5 pt-4 border-t border-border">
              <p className="text-xs text-muted-foreground mb-2">Cobrado por método</p>
              <div className="space-y-2">
                {methodDistribution.map(({ label, pct, color, monto }) => (
                  <div key={label} className="flex items-center gap-2">
                    <div
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <span className="text-xs text-muted-foreground flex-1">{label}</span>
                    <span className="text-xs font-semibold text-foreground tabular-nums">
                      ${monto.toLocaleString('es-AR')}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums w-9 text-right">
                      {pct}%
                    </span>
                    <div className="w-20 h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: color }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {showRegistrar && <RegistrarPagoModal onClose={() => setShowRegistrar(false)} />}
      {collectingPayment && (
        <CobrarModal payment={collectingPayment} onClose={() => setCollectingPayment(null)} />
      )}
      {linkPayment && <MpLinkModal payment={linkPayment} onClose={() => setLinkPayment(null)} />}
      {anulando && (
        <AnularCobroModal
          pago={anulando}
          onClose={() => setAnulando(null)}
          onAnulado={() => setAnulando(null)}
        />
      )}
      {anulandoCuota && (
        <AnularCuotaModal pago={anulandoCuota} onClose={() => setAnulandoCuota(null)} />
      )}
    </div>
  )
}
