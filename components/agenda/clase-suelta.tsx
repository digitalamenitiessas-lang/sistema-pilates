'use client'

/**
 * La clase suelta: alguien sin plan que viene a una clase (0099).
 *
 * Pedido del estudio del 22/12: gente que está unos días en Tucumán. No
 * es una venta de plan, así que no pasa por la ficha ni por Planes: con
 * nombre y teléfono alcanza, y la base crea la ficha —sin portal—, la
 * anota y le deja el cobro pendiente.
 *
 * Cobrar no se reimplementa acá: al terminar se abre el "Cobrar" de
 * siempre con ese cobro. Si paga cuando viene, queda pendiente y a la
 * vista en la misma clase, con su "Cobrar"; también está en Pagos.
 */

import { useState } from 'react'
import { Loader2, Ticket, X } from 'lucide-react'
import { useData, useStudio } from '@/lib/data-context'
import { CobrarModal, mediosParaCobrar } from '@/components/pagos/pagos-page'
import {
  anotarClaseSuelta,
  cubreLaFecha,
  ordenDeCobro,
  precioConAjuste,
  settingNum,
  settingText,
} from '@/lib/api'
import type { Payment, Student } from '@/lib/types'

const plata = (n: number) => `$${n.toLocaleString('es-AR')}`

/** Para comparar nombres como los escribe el mostrador: sin tildes ni mayúsculas. */
const plano = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

export function ClaseSuelta({
  classId,
  fecha,
  precioPropio,
  completa,
  cliente,
  yaAnotados,
  onElegir,
  onAnotada,
}: {
  classId: string
  fecha: string
  /** El de un taller, que tiene el suyo (0017). */
  precioPropio: number | null
  completa: boolean
  /** Quien esté elegido en el selector de la clase, si hay alguien. */
  cliente?: Student
  yaAnotados: Set<string>
  /** Pasar a alguien que ya tiene ficha al selector de la clase. */
  onElegir: (clienteId: string) => void
  onAnotada: (clienteId: string, nombre: string) => void
}) {
  const { refresh, can, canWrite, permisosReady } = useData()
  const { students, memberships, reservations, payments, settings, paymentMethods } = useStudio()

  const [abierto, setAbierto] = useState(false)
  const [nombre, setNombre] = useState('')
  const [telefono, setTelefono] = useState('')
  const [saving, setSaving] = useState<'cobrar' | 'despues' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [cobrando, setCobrando] = useState<Payment | null>(null)

  // Sin la 0099 el parámetro no existe y no hay a quién llamar: no se
  // ofrece. Con el precio vacío sí se muestra, y la base dice qué falta.
  const migrada = settings.single_class_price !== undefined
  const puede = permisosReady
    ? can('reservas.crear') && can('reservas.excepcion') && can('pagos.registrar')
    : canWrite

  // Las de esta clase que todavía no pagaron. Una vez anotada, la persona
  // sale del selector, así que sin esto había que ir a buscarla a Pagos
  // justo cuando llega.
  const deEstaClase = new Set(
    reservations
      .filter((r) => r.classId === classId && r.date === fecha && r.status !== 'cancelada')
      .map((r) => r.id)
  )
  const sinCobrar = payments.filter(
    (p) =>
      !!p.reservaId &&
      deEstaClase.has(p.reservaId) &&
      (p.status === 'pendiente' || p.status === 'vencido')
  )

  // Va también cuando el botón no se ofrece: si tomó el último lugar, la
  // clase ya está completa y el cobro recién empieza.
  const loPendiente = (
    <>
      {sinCobrar.length > 0 && (
        <div className="rounded-xl bg-aviso-suave px-3 py-2.5 space-y-1.5">
          <p className="text-[11px] font-bold text-aviso-fuerte">
            {sinCobrar.length === 1 ? 'Clase suelta sin cobrar' : 'Clases sueltas sin cobrar'}
          </p>
          {sinCobrar.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2">
              <span className="text-xs text-aviso-fuerte truncate">
                {p.studentName} · {plata(p.amount)}
              </span>
              <button
                type="button"
                onClick={() => setCobrando(p)}
                className="shrink-0 px-2.5 py-1 rounded-lg bg-aviso-fuerte text-background text-[11px] font-semibold hover:opacity-90 transition-opacity"
              >
                Cobrar
              </button>
            </div>
          ))}
        </div>
      )}
      {aviso && (
        <p className="text-[11px] text-info-fuerte bg-info-suave rounded-xl px-3 py-2">{aviso}</p>
      )}
      {cobrando && <CobrarModal payment={cobrando} onClose={() => setCobrando(null)} />}
    </>
  )
  if (!migrada || !puede) return null
  if (completa) return loPendiente

  // A quien le quedan clases, la clase le sale del plan: es la misma
  // elección que hace la base (`membresia_para`), que igual lo rechaza.
  const suPlan = cliente
    ? memberships
        .filter((m) => m.studentId === cliente.id && cubreLaFecha(m, fecha))
        .sort(ordenDeCobro)[0]
    : undefined
  if (suPlan && suPlan.classesUsed < suPlan.classesTotal) return loPendiente

  const precio = precioPropio || settingNum(settings, 'single_class_price', 0)
  const redondeo = settingText(settings, 'price_rounding', 'cincuenta')
  // Un renglón por precio y no por medio: dos transferencias que cobran lo
  // mismo no necesitan dos renglones.
  const precios = new Map<number, string[]>()
  for (const m of mediosParaCobrar(paymentMethods)) {
    const p = precioConAjuste(precio, m.ajustePct ?? 0, redondeo)
    precios.set(p, [...(precios.get(p) ?? []), m.name])
  }

  // Quien ya vino una vez tiene ficha: se ofrece antes de crear otra.
  const buscado = plano(nombre)
  const parecidas =
    !cliente && buscado.length >= 3
      ? students
          .filter((s) => !yaAnotados.has(s.id) && plano(s.name).includes(buscado))
          .slice(0, 4)
      : []

  const cerrar = () => {
    setAbierto(false)
    setNombre('')
    setTelefono('')
    setError(null)
  }

  const anotar = async (cobrarAhora: boolean) => {
    if (!cliente && nombre.trim().length < 3) {
      setError('Escribí el nombre y el apellido de quien viene.')
      return
    }
    setSaving(cobrarAhora ? 'cobrar' : 'despues')
    setError(null)
    setAviso(null)
    try {
      const r = await anotarClaseSuelta({
        classId,
        date: fecha,
        ...(cliente ? { studentId: cliente.id } : { nombre, telefono }),
      })
      const suNombre = cliente?.name ?? nombre.replace(/\s+/g, ' ').trim()
      await refresh()
      cerrar()
      onAnotada(r.clienteId, suNombre)
      if (r.pagada) {
        setAviso(`${suNombre} ya había pagado esta clase: no hay nada que cobrar.`)
      } else if (cobrarAhora) {
        setCobrando({
          id: r.cobroId,
          studentId: r.clienteId,
          studentName: suNombre,
          membershipId: '',
          planName: r.concepto,
          amount: r.precio,
          date: '',
          dueDate: r.vence,
          status: 'pendiente',
          origen: 'suelto',
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anotar la clase suelta')
    } finally {
      setSaving(null)
    }
  }

  const campo =
    'w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:border-primary transition-colors'

  return (
    <>
      {!abierto ? (
        <button
          type="button"
          onClick={() => {
            setAbierto(true)
            setAviso(null)
          }}
          className="w-full py-2 rounded-xl border border-dashed border-border text-xs font-semibold text-foreground hover:bg-muted transition-colors flex items-center justify-center gap-1.5"
        >
          <Ticket className="w-3.5 h-3.5" />
          Clase suelta (sin plan)
        </button>
      ) : (
        <div className="rounded-xl border border-border px-3 py-3 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-foreground">Clase suelta</p>
              <p className="text-[11px] text-muted-foreground">
                {cliente
                  ? `Para ${cliente.name}, sin descontar de ningún plan.`
                  : 'Para quien viene sin plan. No se le crea acceso al portal.'}
              </p>
            </div>
            <button
              type="button"
              onClick={cerrar}
              aria-label="Cerrar clase suelta"
              className="w-6 h-6 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {!cliente && (
            <>
              <input
                value={nombre}
                onChange={(e) => {
                  setNombre(e.target.value)
                  setError(null)
                }}
                placeholder="Nombre y apellido"
                aria-label="Nombre y apellido"
                className={campo}
              />
              {parecidas.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] text-muted-foreground">
                    Si ya vino antes, usá su ficha:
                  </p>
                  {parecidas.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted px-2.5 py-1.5">
                      <span className="text-xs text-foreground truncate">{s.name}</span>
                      <button
                        type="button"
                        disabled={saving !== null}
                        onClick={() => {
                          setNombre('')
                          setTelefono('')
                          onElegir(s.id)
                        }}
                        className="text-[11px] font-semibold text-primary-fuerte underline shrink-0 disabled:opacity-50"
                      >
                        Es esta persona
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <input
                value={telefono}
                onChange={(e) => setTelefono(e.target.value)}
                placeholder="Teléfono (opcional)"
                aria-label="Teléfono"
                inputMode="tel"
                className={campo}
              />
            </>
          )}

          {precio > 0 && (
            <div className="rounded-lg bg-muted px-2.5 py-2 space-y-0.5">
              {[...precios.entries()]
                .sort(([a], [b]) => a - b)
                .map(([p, medios]) => (
                  <p key={p} className="flex justify-between gap-3 text-[11px] text-muted-foreground">
                    <span className="min-w-0">{medios.join(', ')}</span>
                    <span className="font-semibold text-foreground tabular-nums shrink-0">{plata(p)}</span>
                  </p>
                ))}
            </div>
          )}

          {error && (
            <p className="text-xs text-destructive-fuerte bg-destructive/10 rounded-lg px-3 py-2">{error}</p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving !== null}
              onClick={() => anotar(true)}
              className="flex-1 py-2 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {saving === 'cobrar' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Anotar y cobrar
            </button>
            <button
              type="button"
              disabled={saving !== null}
              onClick={() => anotar(false)}
              className="flex-1 py-2 rounded-lg text-xs font-semibold border border-border text-foreground hover:bg-muted disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {saving === 'despues' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Anotar, paga después
            </button>
          </div>
        </div>
      )}

      {loPendiente}
    </>
  )
}
