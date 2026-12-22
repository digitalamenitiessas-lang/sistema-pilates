'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Users,
  Clock,
  X,
  MapPin,
  User,
  Loader2,
  Plus,
  Pencil,
  Trash2,
  Sparkles,
  UserCheck,
  CalendarOff,
  ClipboardCheck,
  Check,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useData, useStudio } from '@/lib/data-context'
import { disciplineStyle } from '@/lib/disciplines'
import { TomarAsistencia, useVentanaDeAsistencia } from '@/components/asistencia/tomar-asistencia'
import { ClaseSuelta } from '@/components/agenda/clase-suelta'
import { PanelDelCliente } from '@/components/agenda/panel-del-cliente'
import { TurnosDeLaClase } from '@/components/agenda/turnos-de-la-clase'
import {
  addDays,
  diaDeLaFecha,
  semanaDeTrabajo,
  createReservation,
  clearClassDate,
  hoyISO,
  createClassSession,
  setClassDateTeacher,
  settingNum,
  suspendClassDate,
  updateClassSession,
  deactivateClassSession,
  clasesRecuperables,
  fetchWeekOccupancy,
  type ClassInput,
  type Occupancy,
} from '@/lib/api'
import type { ClassSession, Discipline } from '@/lib/types'

const DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const DAYS_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
const AVISO_DOMINGO =
  'Esa fecha cae domingo, y el estudio no abre los domingos: la Agenda y el portal van de lunes a sábado, así que la clase no la vería nadie. Elegí otra fecha.'
const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']


/** Clase con cupos calculados para una semana determinada. */
type WeekClass = ClassSession & {
  date: string
  /** Las que hay que mirar al pasar lista, incluidas las ausentes */
  conLista: number
  /** Ese día no se dicta (migración 0018) */
  suspended?: boolean
  /** Ese día la da otra profesora */
  substitute?: boolean
  /** La profesora de siempre, para saber a quién se vuelve */
  titularName?: string
  occurrenceReason?: string
  /** La suspendió un feriado de Configuración (0093), no se suspendió a mano */
  feriado?: boolean
}

function shortDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTH_NAMES[m - 1].slice(0, 3)}`
}

function ClassCard({ cls, onClick }: { cls: WeekClass; onClick: () => void }) {
  const { disciplines } = useStudio()
  const colors = disciplineStyle(disciplines, cls.discipline)
  const isFull = cls.enrolled >= cls.capacity
  const pct = (cls.enrolled / cls.capacity) * 100

  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full text-left rounded-xl p-2.5 mb-1.5 border transition-all hover:shadow-md hover:-translate-y-0.5 group',
        'border-transparent hover:border-current/20'
      )}
      style={{
        backgroundColor: cls.suspended ? undefined : colors.bg,
        borderLeftColor: cls.suspended ? 'var(--muted-foreground)' : colors.dot,
        borderLeftWidth: '3px',
      }}
    >
      <div className="flex items-start justify-between gap-1 mb-1">
        <p
          className={cn(
            'text-xs font-semibold leading-tight line-clamp-2',
            cls.suspended && 'line-through'
          )}
          style={{ color: cls.suspended ? 'var(--muted-foreground)' : colors.text }}
        >
          {cls.kind === 'especial' && <Sparkles className="w-3 h-3 inline-block mr-1 -mt-0.5" />}
          {cls.substitute && <UserCheck className="w-3 h-3 inline-block mr-1 -mt-0.5" />}
          {cls.title}
        </p>
        {isFull && (
          <span className="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-destructive/15 text-destructive-fuerte">
            LLENA
          </span>
        )}
      </div>
      <p className="text-[10px] text-muted-foreground mb-1.5 truncate">
        {cls.time} · {cls.teacherName}
      </p>
      {/* Occupancy bar */}
      <div className="flex items-center gap-1.5">
        <div className="flex-1 h-1 rounded-full bg-foreground/10 overflow-hidden">
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.min(pct, 100)}%`,
              backgroundColor: pct >= 100 ? 'var(--destructive)' : pct >= 80 ? 'var(--aviso)' : colors.dot,
            }}
          />
        </div>
        {/* CUÁNTAS HAY ANOTADAS, que es lo que se mira de un vistazo.
            Lo pidió Matías el 23/09: "necesito que esté un poco más
            visible la cantidad de alumnos que están por clase".

            Estaba en 10px y en gris de texto secundario, del mismo tamaño
            que la hora y la profesora. Con doce clases por día y seis
            días a la vista, el dato que se busca al abrir la Agenda
            quedaba perdido entre los que ya se saben.

            El número de anotadas crece y va en el color del texto; el
            cupo queda chico y atenuado, porque es el mismo en todas las
            clases y no aporta a la comparación. Y toma color cuando pasa
            algo: ámbar cuando está por llenarse, rojo cuando se llenó.

            Lo que NO se hace es pintarlo del color de la disciplina, que
            es lo que había antes de que alguien lo midiera: sobre el
            fondo de la tarjeta quedaba en 2.7:1. El color de la
            disciplina lo lleva la barra, que es decoración. */}
        <span
          className={cn(
            'text-sm font-bold tabular-nums leading-none shrink-0',
            pct >= 100
              ? 'text-destructive-fuerte'
              : pct >= 80
                ? 'text-aviso-fuerte'
                : 'text-foreground'
          )}
        >
          {cls.enrolled}
          <span className="text-[10px] font-medium text-muted-foreground">/{cls.capacity}</span>
        </span>
      </div>
      {cls.waitlist > 0 && (
        <p className="text-[9px] text-aviso-fuerte mt-0.5">+{cls.waitlist} en espera</p>
      )}
    </button>
  )
}

function ClassFormModal({ cls, onClose }: { cls?: ClassSession; onClose: () => void }) {
  const { refresh } = useData()
  const { teachers, rooms, disciplines, settings } = useStudio()
  const isEdit = !!cls

  // La grilla del estudio es toda de clases iguales: si el formulario no
  // arranca en el largo y el cupo que se dicta de verdad, cargar la semana
  // es corregir los mismos dos campos una vez por clase.
  const duracionPorDefecto = settingNum(settings, 'class_default_minutes', 50)
  const cupoPorDefecto = settingNum(settings, 'class_default_capacity', 8)

  const [title, setTitle] = useState(cls?.title ?? '')
  // La primera del catálogo, no un nombre escrito acá. Y el catálogo trae
  // solo las activas, así que desde la 0033 —que apagó las de demo— la
  // primera es 'Pilates Reformer', la única que el estudio dicta.
  const [discipline, setDiscipline] = useState<Discipline>(
    cls?.discipline ?? disciplines[0]?.name ?? ''
  )
  const [teacherId, setTeacherId] = useState(cls?.teacherId ?? '')
  const [dayOfWeek, setDayOfWeek] = useState(cls?.dayOfWeek ?? 0)
  const [startTime, setStartTime] = useState(cls?.time ?? '09:00')
  const [duration, setDuration] = useState(String(cls?.durationMinutes ?? duracionPorDefecto))
  const [capacity, setCapacity] = useState(String(cls?.capacity ?? cupoPorDefecto))
  const [room, setRoom] = useState(cls?.room ?? (rooms[0]?.name ?? ''))
  const [kind, setKind] = useState<'regular' | 'especial'>(cls?.kind ?? 'regular')
  const [date, setDate] = useState(cls?.date ?? '')
  const [description, setDescription] = useState(cls?.description ?? '')
  const [level, setLevel] = useState(cls?.level ?? '')
  const [price, setPrice] = useState(cls?.price != null ? String(cls.price) : '')
  const [requirements, setRequirements] = useState(cls?.requirements ?? '')
  const [bookable, setBookable] = useState(cls?.bookable ?? true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // El día de una regular se elige de un menú que termina en el sábado;
  // el de una especial sale de la fecha, y la fecha aceptaba un domingo.
  // Esa clase se guardaba sin quejarse y no aparecía en ningún lado: la
  // Agenda y el portal dibujan de lunes a sábado, así que nadie la veía,
  // nadie la reservaba y nadie le tomaba lista — pero la liquidación sí
  // se la contaba a la profesora, porque `sesiones_dictadas` la encuentra
  // por la fecha. Se frena en vez de avisar porque no hay forma de que
  // sirva.
  const especialEnDomingo = kind === 'especial' && !!date && diaDeLaFecha(date) === 6

  const inputClass =
    'w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary transition-colors'
  const labelClass =
    'text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5 block'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!teacherId) {
      setError('Seleccioná profesor/a')
      return
    }
    if (kind === 'especial' && !date) {
      setError('Una clase especial necesita su fecha')
      return
    }
    if (especialEnDomingo) {
      setError(AVISO_DOMINGO)
      return
    }
    setSaving(true)
    setError(null)

    // En una especial el día de la semana se deriva de la fecha, así la
    // grilla la ubica igual que a cualquier otra.
    const input: ClassInput = {
      title,
      discipline,
      teacherId,
      dayOfWeek: kind === 'especial' ? diaDeLaFecha(date) : dayOfWeek,
      startTime,
      durationMinutes: Number(duration) || duracionPorDefecto,
      capacity: Number(capacity) || cupoPorDefecto,
      room,
      color: disciplineStyle(disciplines, discipline).dot,
      kind,
      date: kind === 'especial' ? date : null,
      description,
      level,
      price: price.trim() === '' ? null : Number(price),
      requirements,
      bookable,
    }
    try {
      if (isEdit) await updateClassSession(cls.id, input)
      else await createClassSession(input)
      await refresh()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la clase')
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-foreground/20 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="bg-card rounded-2xl shadow-2xl w-full max-w-md border border-border overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <h2 className="text-base font-bold text-foreground">{isEdit ? 'Editar clase' : 'Nueva clase'}</h2>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <div>
            <label className={labelClass}>Tipo de clase</label>
            <div className="grid grid-cols-2 gap-2">
              {([
                { k: 'regular', t: 'Regular', s: 'Se repite todas las semanas' },
                { k: 'especial', t: 'Especial', s: 'Taller o evento, con su fecha' },
              ] as const).map((o) => (
                <button
                  key={o.k}
                  type="button"
                  onClick={() => setKind(o.k)}
                  className={cn(
                    'rounded-xl border px-3 py-2 text-left transition-colors',
                    kind === o.k
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:border-primary/40'
                  )}
                >
                  <span className="block text-sm font-semibold text-foreground">{o.t}</span>
                  <span className="block text-[11px] text-muted-foreground leading-tight mt-0.5">
                    {o.s}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={labelClass}>Nombre de la clase *</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Ej: Reformer Intermedio" className={inputClass} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Disciplina</label>
              <select value={discipline} onChange={(e) => setDiscipline(e.target.value as Discipline)} className={inputClass}>
                {/* Sin catálogo no hay nada que elegir, y el select tiene que
                    poder mostrar eso en vez de un valor que no existe. */}
                {disciplines.length === 0 && <option value="">Sin disciplinas cargadas</option>}
                {/* Una clase vieja puede tener una disciplina que el estudio
                    dio de baja. Si no se ofrece, el select aparece en blanco y
                    la clase parece no tener disciplina cuando sí la tiene. Se
                    muestra marcada, para que se vea que hay que cambiarla. */}
                {discipline && !disciplines.some((d) => d.name === discipline) && (
                  <option value={discipline}>{discipline} — dada de baja</option>
                )}
                {disciplines.map((d) => (
                  <option key={d.id} value={d.name}>{d.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Profesor/a *</label>
              <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)} required className={inputClass}>
                <option value="">Seleccionar...</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div>
              {kind === 'especial' ? (
                <>
                  <label className={labelClass}>Fecha *</label>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                    className={inputClass}
                  />
                  {especialEnDomingo && (
                    <p className="text-[11px] text-destructive-fuerte mt-1">{AVISO_DOMINGO}</p>
                  )}
                </>
              ) : (
                <>
                  <label className={labelClass}>Día</label>
                  <select value={dayOfWeek} onChange={(e) => setDayOfWeek(Number(e.target.value))} className={inputClass}>
                    {DAYS.map((d, i) => (
                      <option key={d} value={i}>{d}</option>
                    ))}
                  </select>
                </>
              )}
            </div>
            <div>
              <label className={labelClass}>Hora de inicio</label>
              <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Duración (min)</label>
              <input type="number" min="15" step="5" value={duration} onChange={(e) => setDuration(e.target.value)} required className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Cupo máximo</label>
              <input type="number" min="1" value={capacity} onChange={(e) => setCapacity(e.target.value)} required className={inputClass} />
            </div>
          </div>

          <div>
            <label className={labelClass}>Sala</label>
            {rooms.length > 0 ? (
              <select value={room} onChange={(e) => setRoom(e.target.value)} className={inputClass}>
                {!rooms.some((r) => r.name === room) && room && <option value={room}>{room}</option>}
                {rooms.map((r) => (
                  <option key={r.id} value={r.name}>{r.name}</option>
                ))}
              </select>
            ) : (
              <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Ej: Sala Reformer" className={inputClass} />
            )}
          </div>

          <div>
            <label className={labelClass}>Descripción</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="De qué se trata. Se muestra en la web y en el portal."
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Nivel o público</label>
              <input
                value={level}
                onChange={(e) => setLevel(e.target.value)}
                placeholder="Ej: Embarazadas"
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>Precio</label>
              <input
                type="number"
                min="0"
                step="100"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="Incluida en el plan"
                className={inputClass}
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Vacío = la cubre la membresía
              </p>
            </div>
          </div>

          <div>
            <label className={labelClass}>Requisitos</label>
            <input
              value={requirements}
              onChange={(e) => setRequirements(e.target.value)}
              placeholder="Ej: traer toalla y media antideslizante"
              className={inputClass}
            />
          </div>

          <button
            type="button"
            onClick={() => setBookable(!bookable)}
            className="flex items-start gap-3 w-full text-left"
          >
            <span
              className={cn(
                'w-10 h-6 rounded-full transition-colors relative shrink-0 mt-0.5',
                bookable ? 'bg-primary' : 'bg-muted'
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 w-5 h-5 rounded-full bg-card shadow transition-transform',
                  bookable ? 'translate-x-[18px]' : 'translate-x-0.5'
                )}
              />
            </span>
            <span>
              <span className="block text-sm font-medium text-foreground">
                El cliente puede reservarla solo
              </span>
              <span className="block text-[11px] text-muted-foreground leading-tight">
                Apagado: se muestra en la agenda, pero el lugar lo asigna recepción
              </span>
            </span>
          </button>

          {error && <p className="text-sm text-destructive-fuerte bg-destructive/10 rounded-xl px-3 py-2">{error}</p>}
        </div>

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
            disabled={saving || especialEnDomingo}
            className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {isEdit ? 'Guardar cambios' : 'Crear clase'}
          </button>
        </div>
      </form>
    </div>
  )
}

function ClassDetailModal({
  cls,
  onClose,
  onEdit,
}: {
  cls: WeekClass
  onClose: () => void
  onEdit: (cls: ClassSession) => void
}) {
  const { refresh, canWrite, can } = useData()
  const { students, disciplines, teachers, reservations, memberships, settings, settingsMeta } =
    useStudio()
  const colors = disciplineStyle(disciplines, cls.discipline)
  const isFull = cls.enrolled >= cls.capacity
  const [dayBusy, setDayBusy] = useState(false)
  const [dayError, setDayError] = useState<string | null>(null)
  const [tomandoAsistencia, setTomandoAsistencia] = useState(false)
  // La profesora puede tomar asistencia sin poder editar nada más.
  const puedeMarcarAsistencia = can('reservas.asistencia') || canWrite
  // Y sólo desde un rato antes de que empiece (0085). Antes, el botón
  // abre la lista para ver quién viene, sin marcar.
  const ventana = useVentanaDeAsistencia()
  const listaAbierta = ventana.abierta(cls.id, cls.date, cls.time)

  // Excepciones de esa fecha: suspender el día o cambiar la profesora
  // (migración 0018). Solo tocan ESE día, no la clase entera.
  const runDay = async (action: () => Promise<void>) => {
    setDayBusy(true)
    setDayError(null)
    try {
      await action()
      await refresh()
    } catch (err) {
      setDayError(err instanceof Error ? err.message : 'No se pudo guardar')
    } finally {
      setDayBusy(false)
    }
  }

  const suspender = () => {
    const motivo = window.prompt(
      'Motivo de la suspensión (lo va a ver el cliente):',
      cls.occurrenceReason || 'Feriado'
    )
    if (motivo === null) return
    runDay(() => suspendClassDate(cls.id, cls.date, motivo))
  }

  const reactivar = () => runDay(() => clearClassDate(cls.id, cls.date))

  const reemplazar = (teacherId: string) => {
    if (!teacherId) {
      runDay(() => clearClassDate(cls.id, cls.date))
      return
    }
    runDay(() => setClassDateTeacher(cls.id, cls.date, teacherId))
  }

  // Las que ya tienen reserva viva en esa clase y esa fecha.
  const yaAnotadas = useMemo(
    () =>
      new Set(
        reservations
          .filter((r) => r.classId === cls.id && r.date === cls.date && r.status !== 'cancelada')
          .map((r) => r.studentId)
      ),
    [reservations, cls.id, cls.date]
  )

  const pct = Math.round((cls.enrolled / cls.capacity) * 100)

  const [studentId, setStudentId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Quiénes se anotaron sin cerrar el panel. Antes esto era un cartel que
  // reemplazaba el formulario, así que llenar una clase de seis eran seis
  // aperturas del modal: la fricción número uno del mostrador.
  const [anotadas, setAnotadas] = useState<
    { nombre: string; espera: boolean; recupero: boolean; excepcion: boolean; suelta?: boolean }[]
  >([])
  // Qué clase perdida repone esta reserva, si repone alguna (0046).
  const [recuperaId, setRecuperaId] = useState('')
  // La excepción autorizada no se ofrece de entrada: aparece recién
  // cuando la base rechaza por falta de plan. Pedirle el motivo antes
  // sería invitar a saltear la regla en el caso normal, que es el 99%.
  const [ofreceExcepcion, setOfreceExcepcion] = useState(false)
  const [motivo, setMotivo] = useState('')

  const puedeAutorizar = can('reservas.excepcion')
  const clienteElegido = studentId ? students.find((s) => s.id === studentId) : undefined

  // Las que perdió y todavía puede reponer en esta fecha. Se recalcula al
  // cambiar de cliente; con la 0046 sin correr la lista da vacía sola,
  // porque ninguna reserva trae cancelKind ni membershipId.
  const recuperables = useMemo(
    () =>
      studentId
        ? clasesRecuperables(reservations, memberships, studentId, cls.date, settings, settingsMeta)
        : [],
    [reservations, memberships, studentId, cls.date, settings, settingsMeta]
  )

  const elegirCliente = (id: string) => {
    setStudentId(id)
    setRecuperaId('')
    setOfreceExcepcion(false)
    setMotivo('')
    setError(null)
  }

  /**
   * Los dos rechazos que una excepción puede levantar, tal como los
   * escribe `consumir_clase` (0029 + 0046). Se buscan por su parte
   * estable: el resto del mensaje lleva la fecha o el número de clases.
   * Si algún día cambia la redacción, el botón deja de ofrecerse y el
   * mostrador ve el error — no se rompe nada en silencio.
   */
  const levantableConExcepcion = (msg: string) =>
    msg.includes('membresía vigente') || msg.includes('clases de su plan')

  const reserve = async (waitlist: boolean, motivoExcepcion?: string) => {
    if (!studentId) {
      setError('Seleccioná un cliente primero')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await createReservation(
        studentId,
        cls.id,
        cls.date,
        waitlist ? 'lista de espera' : 'confirmada',
        {
          ...(recuperaId ? { recovers: recuperaId } : {}),
          ...(motivoExcepcion ? { overrideReason: motivoExcepcion } : {}),
        }
      )
      const nombre = students.find((s) => s.id === studentId)?.name ?? ''
      await refresh()
      setAnotadas((prev) => [
        ...prev,
        { nombre, espera: waitlist, recupero: !!recuperaId, excepcion: !!motivoExcepcion },
      ])
      elegirCliente('')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo crear la reserva'
      setError(msg)
      if (!motivoExcepcion && puedeAutorizar && levantableConExcepcion(msg)) {
        setOfreceExcepcion(true)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!window.confirm(`¿Eliminar "${cls.title}" de la grilla? El historial de reservas se conserva.`)) return
    setSaving(true)
    try {
      await deactivateClassSession(cls.id)
      await refresh()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la clase')
      setSaving(false)
    }
  }

  if (tomandoAsistencia) {
    return (
      <TomarAsistencia
        classId={cls.id}
        date={cls.date}
        title={cls.title}
        time={cls.time}
        onClose={() => setTomandoAsistencia(false)}
      />
    )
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
        {/* Header */}
        <div
          className="px-5 py-4 flex items-start justify-between"
          style={{ backgroundColor: `${colors.dot}18` }}
        >
          <div>
            <span
              className="text-[10px] font-semibold px-2 py-0.5 rounded-full mb-2 inline-block"
              style={{ backgroundColor: colors.bg, color: colors.text }}
            >
              {cls.discipline}
            </span>
            {cls.kind === 'especial' && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full mb-2 ml-1.5 inline-flex items-center gap-1 bg-foreground/10 text-foreground">
                <Sparkles className="w-3 h-3" />
                Especial
              </span>
            )}
            <h3 className="text-base font-bold text-foreground">{cls.title}</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {shortDate(cls.date)}
              {cls.level && ` · ${cls.level}`}
            </p>
            {cls.description && (
              <p className="text-xs text-foreground/70 mt-1.5 max-w-xs">{cls.description}</p>
            )}
            {(cls.price != null || cls.requirements || !cls.bookable) && (
              <div className="mt-1.5 space-y-0.5">
                {cls.price != null && (
                  <p className="text-xs font-semibold text-foreground">
                    ${cls.price.toLocaleString('es-AR')} — se cobra aparte
                  </p>
                )}
                {cls.requirements && (
                  <p className="text-[11px] text-muted-foreground">Requisitos: {cls.requirements}</p>
                )}
                {!cls.bookable && (
                  <p className="text-[11px] text-muted-foreground">
                    El cliente no la reserva solo: el lugar lo asigna recepción
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1">
            {canWrite && (
              <>
                <button
                  onClick={() => onEdit(cls)}
                  title="Editar clase"
                  className="w-7 h-7 rounded-full hover:bg-foreground/10 flex items-center justify-center text-muted-foreground"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={handleDelete}
                  title="Eliminar clase"
                  className="w-7 h-7 rounded-full hover:bg-destructive/15 flex items-center justify-center text-muted-foreground hover:text-destructive-fuerte"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-full hover:bg-foreground/10 flex items-center justify-center text-muted-foreground"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 py-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-muted-foreground" />
              <div>
                <p className="text-[10px] text-muted-foreground">Horario</p>
                <p className="text-sm font-semibold text-foreground">
                  {cls.time} · {cls.durationMinutes}min
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-muted-foreground" />
              <div>
                <p className="text-[10px] text-muted-foreground">Sala</p>
                <p className="text-sm font-semibold text-foreground">{cls.room}</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-muted-foreground" />
            <div>
              <p className="text-[10px] text-muted-foreground">Profesora/or</p>
              <p className="text-sm font-semibold text-foreground">{cls.teacherName}</p>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-muted">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">Ocupación</span>
              </div>
              <span className="text-xs font-bold text-foreground">
                {cls.enrolled}/{cls.capacity} ({pct}%)
              </span>
            </div>
            <div className="h-2 rounded-full bg-border overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.min(pct, 100)}%`,
                  backgroundColor: pct >= 100 ? 'var(--destructive)' : pct >= 80 ? 'var(--aviso)' : colors.dot,
                }}
              />
            </div>
            {isFull && cls.waitlist > 0 && (
              <p className="text-xs text-aviso-fuerte mt-1.5">
                {cls.waitlist} persona{cls.waitlist !== 1 ? 's' : ''} en lista de espera
              </p>
            )}
          </div>

          {/* Ese día en particular: suspender o cambiar la profesora */}
          {canWrite && (
            <div className="rounded-xl border border-border p-3 space-y-2.5">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                Solo para el {shortDate(cls.date)}
              </p>

              {cls.suspended ? (
                <div className="space-y-2">
                  <p className="text-xs text-foreground">
                    {cls.feriado ? 'Día cerrado' : 'Suspendida'}
                    {cls.occurrenceReason && `: ${cls.occurrenceReason}`}
                  </p>
                  {cls.feriado && (
                    <p className="text-[11px] text-muted-foreground leading-tight">
                      Es un feriado de Configuración → Feriados. “Volver a dictarla” abre sólo esta
                      clase; el resto del día sigue cerrado.
                    </p>
                  )}
                  <button
                    disabled={dayBusy}
                    onClick={reactivar}
                    className="w-full py-2 rounded-xl border border-border text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    Volver a dictarla
                  </button>
                </div>
              ) : (
                <>
                  <select
                    value={cls.substitute ? teachers.find((t) => t.name === cls.teacherName)?.id ?? '' : ''}
                    disabled={dayBusy}
                    onChange={(e) => reemplazar(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-xs text-foreground outline-none focus:border-primary"
                  >
                    <option value="">
                      La da {cls.titularName ?? cls.teacherName} (como siempre)
                    </option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        Ese día la da {t.name}
                      </option>
                    ))}
                  </select>

                  <button
                    disabled={dayBusy}
                    onClick={suspender}
                    className="w-full py-2 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:text-destructive-fuerte hover:border-destructive/40 disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    <CalendarOff className="w-3.5 h-3.5" />
                    Suspender este día
                  </button>
                </>
              )}

              {!cls.suspended && cls.enrolled > 0 && (
                <p className="text-[11px] text-muted-foreground leading-tight">
                  Hay {cls.enrolled} {cls.enrolled === 1 ? 'reserva' : 'reservas'} para ese día.
                  Suspender no las cancela: no se les descuenta la clase y les queda un aviso en el
                  portal.
                  {can('config.editar') &&
                    ' Para cerrar el día entero y cancelar sus reservas, Configuración → Feriados.'}
                </p>
              )}

              {dayError && <p className="text-xs text-destructive-fuerte">{dayError}</p>}
            </div>
          )}

          {puedeMarcarAsistencia && !cls.suspended && cls.conLista > 0 && (
            <div className="space-y-1.5">
              <button
                onClick={() => setTomandoAsistencia(true)}
                className="w-full py-3 rounded-xl border-2 border-primary text-primary-fuerte text-sm font-bold flex items-center justify-center gap-2 hover:bg-primary/5 transition-colors"
              >
                <ClipboardCheck className="w-4 h-4" />
                {listaAbierta ? 'Tomar asistencia' : 'Ver la lista'}
              </button>
              {!listaAbierta && (
                <p className="text-[11px] text-muted-foreground text-center">
                  La asistencia se marca desde {ventana.cuando(cls.id, cls.date, cls.time)}.
                </p>
              )}
            </div>
          )}

          {!canWrite ? null : cls.suspended ? (
            <p className="text-sm text-center font-semibold text-muted-foreground bg-muted rounded-xl px-3 py-3">
              Clase suspendida ese día
            </p>
          ) : (
            <>
              {anotadas.length > 0 && (
                <div className="rounded-xl bg-exito-suave px-3 py-2.5 space-y-1">
                  {/* Sin este rótulo el nombre con el tilde se leía como "la
                      elegida": el 05/10 el mostrador le dio el fijo a una
                      clienta, la vio acá, apretó Reservar y le pidió
                      elegir a alguien que ya estaba anotada. */}
                  <p className="text-[10px] font-bold uppercase tracking-wide text-exito-fuerte/80">
                    {anotadas.length === 1 ? 'Ya está en la clase' : 'Ya están en la clase'}
                  </p>
                  {anotadas.map((a, i) => (
                    <p key={i} className="text-xs font-semibold text-exito-fuerte flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      {a.nombre}
                      {a.espera && <span className="font-normal">· en lista de espera</span>}
                      {a.recupero && <span className="font-normal">· recupera una clase perdida</span>}
                      {a.suelta && <span className="font-normal">· clase suelta</span>}
                      {a.excepcion && <span className="font-normal">· excepción autorizada</span>}
                    </p>
                  ))}
                </div>
              )}

              <select
                value={studentId}
                onChange={(e) => elegirCliente(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground outline-none focus:border-primary transition-colors"
              >
                <option value="">
                  {anotadas.length > 0 ? 'Anotar a otro cliente...' : 'Cliente a reservar...'}
                </option>
                {/* Sin las que ya tienen lugar ese día: elegirlas de nuevo solo
                    produce el error de reserva duplicada. */}
                {students
                  .filter((s) => !yaAnotadas.has(s.id))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>

              {/* Quién ocupa permanentemente este horario (§2, 0048). Va
                  antes de la ficha del cliente porque es una propiedad de
                  la clase y no de quien se esté anotando. */}
              <TurnosDeLaClase
                classId={cls.id}
                capacity={cls.capacity}
                fecha={cls.date}
                cliente={clienteElegido}
                onAnotada={(anotadaId, nombre) => {
                  // Darle el horario o completárselo también la anota en
                  // esta fecha: queda en la lista de anotadas y, si era la
                  // elegida, sale del selector, igual que con "Reservar".
                  setAnotadas((prev) => [
                    ...prev,
                    { nombre, espera: false, recupero: false, excepcion: false },
                  ])
                  if (anotadaId === studentId) elegirCliente('')
                }}
              />

              {/* La ficha rápida (§1 del pedido del 15/09): con el cliente
                  elegido, el mostrador ve su plan, hasta cuándo, cuántas le
                  quedan y si debe, y puede renovar, cobrar y mover el
                  vencimiento sin salir de acá. */}
              {clienteElegido && <PanelDelCliente student={clienteElegido} />}

              {/* Quien viene por una clase y no tiene plan (0099). */}
              <ClaseSuelta
                classId={cls.id}
                fecha={cls.date}
                precioPropio={cls.price}
                completa={isFull}
                cliente={clienteElegido}
                yaAnotados={yaAnotadas}
                onElegir={elegirCliente}
                onAnotada={(_, nombre) => {
                  setAnotadas((prev) => [
                    ...prev,
                    { nombre, espera: false, recupero: false, excepcion: false, suelta: true },
                  ])
                  elegirCliente('')
                }}
              />

              {/* El recupero (0046). Solo aparece si tiene alguna clase
                  perdida en este período: para la reserva de todos los días
                  el mostrador no ve nada nuevo. */}
              {recuperables.length > 0 && (
                <div className="rounded-xl border border-info/40 bg-info-suave/40 px-3 py-2.5 space-y-1.5">
                  <label className="text-[11px] font-bold text-info-fuerte flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 shrink-0" />
                    Tiene {recuperables.length === 1 ? 'una clase perdida' : `${recuperables.length} clases perdidas`} en este período
                  </label>
                  <select
                    value={recuperaId}
                    onChange={(e) => setRecuperaId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:border-primary transition-colors"
                  >
                    <option value="">Reservar como siempre, descontando una clase</option>
                    {recuperables.map((r) => (
                      <option key={r.id} value={r.id}>
                        Recuperar la del {new Date(`${r.date}T00:00`).toLocaleDateString('es-AR')}
                        {r.time ? ` ${r.time}` : ''} · {r.status === 'ausente' ? 'faltó sin avisar' : 'canceló tarde'}
                      </option>
                    ))}
                  </select>
                  {recuperaId && (
                    <p className="text-[10px] text-info-fuerte">
                      No se le descuenta otra clase: esa ya la pagó.
                    </p>
                  )}
                </div>
              )}

              {error && (
                <p className="text-xs text-destructive-fuerte bg-destructive/10 rounded-xl px-3 py-2">{error}</p>
              )}

              {/* La excepción autorizada (0046). Aparece recién cuando la
                  base rechazó por falta de plan y quien está adelante tiene
                  la clave. El motivo es obligatorio y lo lee la clienta
                  desde su portal, así que se avisa acá. */}
              {ofreceExcepcion && (
                <div className="rounded-xl border border-aviso/50 bg-aviso-suave px-3 py-2.5 space-y-2">
                  <p className="text-[11px] font-bold text-aviso-fuerte">
                    Reservar igual, como excepción
                  </p>
                  <p className="text-[10px] text-aviso-fuerte/90 leading-relaxed">
                    Esta clase no se descuenta de ningún plan y queda tu nombre como quien la
                    autorizó. El cliente ve el motivo desde su portal.
                  </p>
                  <input
                    value={motivo}
                    onChange={(e) => setMotivo(e.target.value)}
                    placeholder="Motivo (ej: renueva mañana)"
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground outline-none focus:border-primary transition-colors"
                  />
                  <div className="flex gap-2">
                    <button
                      disabled={saving || !motivo.trim()}
                      onClick={() => reserve(isFull, motivo.trim())}
                      className="flex-1 py-2 rounded-lg text-xs font-semibold bg-aviso-fuerte text-background disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Autorizar y anotar
                    </button>
                    <button
                      onClick={() => {
                        setOfreceExcepcion(false)
                        setMotivo('')
                      }}
                      className="px-3 py-2 rounded-lg text-xs font-semibold text-muted-foreground hover:bg-muted transition-colors"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {/* Sin cliente elegido el botón se apaga y lo dice, en vez de
                  dejarse apretar para contestar con un error. Después de
                  anotar a alguien el selector vuelve a vacío, así que este
                  es el estado en el que queda el panel la mayor parte del
                  tiempo. */}
              <div className="flex gap-2 pt-1">
                <button
                  disabled={isFull || saving || !studentId}
                  onClick={() => reserve(false)}
                  className={cn(
                    'flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors flex items-center justify-center gap-2',
                    isFull || !studentId
                      ? 'bg-muted text-muted-foreground cursor-not-allowed'
                      : 'text-primary-foreground'
                  )}
                  style={!isFull && studentId ? { backgroundColor: colors.dot } : {}}
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isFull ? 'Clase completa' : !studentId ? 'Elegí a quién anotar' : 'Reservar lugar'}
                </button>
                {isFull && (
                  <button
                    disabled={saving || !studentId}
                    onClick={() => reserve(true)}
                    className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-aviso-suave text-aviso-fuerte transition-colors hover:bg-aviso/30 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    Lista de espera
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function AgendaPage() {
  const { canWrite } = useData()
  const { classes, reservations, disciplines, occurrences } = useStudio()
  const [selectedDisciplines, setSelectedDisciplines] = useState<Discipline[]>([])
  const [selectedClass, setSelectedClass] = useState<WeekClass | null>(null)

  const [showForm, setShowForm] = useState(false)
  const [editingClass, setEditingClass] = useState<ClassSession | undefined>(undefined)

  // Dónde abre: la semana de trabajo de hoy, en el día de hoy. El domingo,
  // en la que viene y con el lunes elegido — antes abría en la que acababa
  // de terminar, de lunes a sábado ya pasados, que el domingo es lo último
  // que se quiere mirar. Hoy sale del reloj del estudio y no del
  // navegador: el día de la vista mobile lo sacaba del navegador, y en
  // otro huso caía en otro día.
  const [arranque] = useState(() => semanaDeTrabajo())
  // La semana como FECHA y no como "cuántas semanas desde hoy", igual que
  // en el portal: con un desplazamiento, la Agenda que quedaba abierta del
  // domingo al lunes se corría sola una semana, porque "esta semana"
  // cambiaba debajo de lo que se estaba mirando.
  const [weekStart, setWeekStart] = useState(arranque.lunes)
  // Día visible en la vista mobile (0=Lun..5=Sáb).
  const [mobileDay, setMobileDay] = useState(arranque.dia)

  const weekEnd = addDays(weekStart, 5)
  const today = hoyISO()
  // "Hoy" vuelve a donde la Agenda abriría ahora: el domingo, al lunes que
  // viene. Se recalcula en cada render y no se toma del arranque, así la
  // Agenda que quedó abierta desde el sábado lo ofrece cuando llega el
  // domingo.
  const semanaDeHoy = semanaDeTrabajo(today)
  const irAHoy = () => {
    setWeekStart(semanaDeHoy.lunes)
    setMobileDay(semanaDeHoy.dia)
  }

  // Cuántas hay anotadas en cada clase de la semana visible, contado por la
  // base.
  //
  // Esta pantalla no puede derivarlo de `reservations` como hacía: desde la
  // 0058 la profesora sólo lee las reservas de SUS clases, así que las de
  // las demás le aparecían en 0/8 — un cupo que miente es peor que un cupo
  // escondido, y quien mira la grilla para saber si entra una clienta más
  // necesita el número de verdad.
  //
  // `class_occupancy` (0005) no tiene `security_invoker`: corre con los
  // permisos del dueño y cuenta todas las reservas. Es la misma llamada,
  // con la misma dependencia en `reservations`, que ya usa el portal de la
  // clienta para mostrar "8 lugares libres" sin ver quién los ocupa.
  //
  // Va por semana visible y no en el paquete del estudio porque acá se
  // navega de semana en semana, y el paquete trae sólo la actual.
  const [ocupacion, setOcupacion] = useState<Map<string, Occupancy>>(new Map())
  useEffect(() => {
    fetchWeekOccupancy(weekStart).then(setOcupacion)
  }, [weekStart, reservations])

  // Cupos por clase para la semana visible
  const weekClasses: WeekClass[] = useMemo(() => {
    const weekLast = addDays(weekStart, 6)
    return classes
      // Una especial solo aparece en la semana de su fecha; las regulares,
      // todas las semanas (migración 0017).
      .filter((c) => c.kind !== 'especial' || (c.date >= weekStart && c.date <= weekLast))
      .map((c) => {
        const date = c.kind === 'especial' && c.date ? c.date : addDays(weekStart, c.dayOfWeek)
        const ofDay = reservations.filter((r) => r.classId === c.id && r.date === date)
        // Si ese día se aparta de la norma, manda la excepción (0018).
        const occ = occurrences.find((o) => o.classId === c.id && o.date === date)
        return {
          ...c,
          date,
          time: occ?.startTime ?? c.time,
          capacity: occ?.capacity ?? c.capacity,
          teacherName: occ?.teacherId ? occ.teacherName : c.teacherName,
          titularName: c.teacherName,
          suspended: occ?.status === 'suspendida',
          feriado: occ?.status === 'suspendida' && !!occ?.feriadoId,
          substitute: !!occ?.teacherId,
          occurrenceReason: occ?.reason ?? '',
          // El cupo lo dice la base; si la vista no contestó, se deriva de
          // lo legible, que es la cuenta correcta para quien lee todo.
          enrolled:
            ocupacion.get(`${c.id}|${date}`)?.confirmed ??
            ofDay.filter((r) => r.status === 'confirmada' || r.status === 'asistió').length,
          // Las que hay que mirar al pasar lista, incluidas las que ya se
          // marcaron ausente. Separado de `enrolled` —que es ocupación—
          // porque si no, marcar ausente a todas dejaba el conteo en cero,
          // el botón de asistencia desaparecía y no había forma de
          // corregir un error de tipeo sin entrar al SQL Editor.
          conLista: ofDay.filter(
            (r) => r.status === 'confirmada' || r.status === 'asistió' || r.status === 'ausente'
          ).length,
          waitlist:
            ocupacion.get(`${c.id}|${date}`)?.waitlist ??
            ofDay.filter((r) => r.status === 'lista de espera').length,
        }
      })
    // `conLista` queda derivado de lo legible a propósito: es para pasar
    // lista, y sólo se pasa lista de la clase propia. La vista además no
    // separa las ausentes, que son justo las que ese número necesita.
  }, [classes, reservations, occurrences, weekStart, ocupacion])

  // El detalle se re-lee de la semana en cada render: si se suspende el día
  // o se cambia la profesora, el modal abierto muestra el cambio al toque
  // en vez de quedarse con la copia del momento en que se abrió.
  const detalle = selectedClass
    ? weekClasses.find((c) => c.id === selectedClass.id && c.date === selectedClass.date) ??
      selectedClass
    : null

  const toggleDiscipline = (d: Discipline) => {
    setSelectedDisciplines((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
    )
  }

  const filtered =
    selectedDisciplines.length === 0
      ? weekClasses
      : weekClasses.filter((c) => selectedDisciplines.includes(c.discipline))

  const weekLabel = `Semana del ${shortDate(weekStart)} — ${shortDate(weekEnd)} ${weekStart.slice(0, 4)}`

  return (
    <div className="flex flex-col h-full">
      {/* Filters */}
      <div className="px-4 md:px-6 py-4 border-b border-border bg-card flex items-center gap-3 flex-wrap">
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          Disciplinas:
        </span>
        <div className="flex flex-wrap gap-1.5">
          {disciplines.map((item) => {
            const d = item.name
            const colors = disciplineStyle(disciplines, d)
            const active = selectedDisciplines.includes(d)
            return (
              <button
                key={item.id}
                onClick={() => toggleDiscipline(d)}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-all border',
                  active
                    ? 'border-transparent'
                    : 'bg-muted text-muted-foreground border-border hover:border-primary/30'
                )}
                style={active ? { backgroundColor: colors.bg, color: colors.text } : undefined}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: colors.dot }}
                />
                {d}
              </button>
            )
          })}
          {selectedDisciplines.length > 0 && (
            <button
              onClick={() => setSelectedDisciplines([])}
              className="px-3 py-1 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              Limpiar
            </button>
          )}
        </div>

        {canWrite && (
          <button
            onClick={() => {
              setEditingClass(undefined)
              setShowForm(true)
            }}
            className="ml-auto flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 transition-opacity shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">Nueva clase</span>
          </button>
        )}
      </div>

      {/* Week navigation */}
      <div className="px-4 md:px-6 py-3 border-b border-border flex items-center justify-between bg-card">
        <button
          onClick={() => setWeekStart((w) => addDays(w, -7))}
          className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Semana anterior"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold text-foreground">{weekLabel}</h2>
          {weekStart !== semanaDeHoy.lunes && (
            <button
              onClick={irAHoy}
              className="text-xs text-primary-fuerte font-medium hover:underline"
            >
              Hoy
            </button>
          )}
        </div>
        <button
          onClick={() => setWeekStart((w) => addDays(w, 7))}
          className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Semana siguiente"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Vista mobile: un día a la vez, sin paneo horizontal */}
      <div className="md:hidden flex-1 overflow-auto p-4 flex flex-col gap-3">
        <div className="grid grid-cols-6 gap-1.5">
          {DAYS_SHORT.map((day, i) => {
            const dayDate = addDays(weekStart, i)
            const isToday = dayDate === today
            const isSelected = mobileDay === i
            return (
              <button
                key={day}
                onClick={() => setMobileDay(i)}
                className={cn(
                  'flex flex-col items-center py-2 rounded-xl border text-xs font-semibold transition-colors',
                  isSelected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : isToday
                    ? 'bg-card text-primary-fuerte border-primary'
                    : 'bg-card text-muted-foreground border-border'
                )}
              >
                <span>{day}</span>
                <span className={cn('text-[10px] font-normal', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')}>
                  {dayDate.slice(8, 10)}
                </span>
              </button>
            )
          })}
        </div>
        <div className="flex flex-col gap-0">
          {(() => {
            const dayCls = filtered
              .filter((c) => c.dayOfWeek === mobileDay)
              .sort((a, b) => a.time.localeCompare(b.time))
            if (dayCls.length === 0) {
              return (
                <div className="h-24 rounded-xl border border-dashed border-border flex items-center justify-center">
                  <span className="text-xs text-muted-foreground">Sin clases este día</span>
                </div>
              )
            }
            return dayCls.map((cls) => (
              <ClassCard key={cls.id} cls={cls} onClick={() => setSelectedClass(cls)} />
            ))
          })()}
        </div>
      </div>

      {/* Grid semanal (desktop) */}
      <div className="hidden md:block flex-1 overflow-auto p-4">
        <div className="grid grid-cols-6 gap-3 min-w-[720px]">
          {/* Day headers */}
          {DAYS.map((day, i) => {
            const dayCount = filtered.filter((c) => c.dayOfWeek === i).length
            const dayDate = addDays(weekStart, i)
            const isToday = dayDate === today
            return (
              <div
                key={day}
                className={cn(
                  'bg-card rounded-xl border p-3 mb-1',
                  isToday ? 'border-primary' : 'border-border'
                )}
              >
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-xs font-bold text-foreground hidden xl:block">{day}</span>
                  <span className="text-xs font-bold text-foreground xl:hidden">{DAYS_SHORT[i]}</span>
                  {dayCount > 0 && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-primary/10 text-primary-fuerte">
                      {dayCount}
                    </span>
                  )}
                </div>
                <p className={cn('text-[10px]', isToday ? 'text-primary-fuerte font-semibold' : 'text-muted-foreground')}>
                  {shortDate(dayDate)}
                </p>
              </div>
            )
          })}

          {/* Class cards per day */}
          {DAYS.map((_, dayIdx) => {
            const dayCls = filtered
              .filter((c) => c.dayOfWeek === dayIdx)
              .sort((a, b) => a.time.localeCompare(b.time))

            return (
              <div key={dayIdx} className="flex flex-col gap-0">
                {dayCls.length === 0 ? (
                  <div className="h-16 rounded-xl border border-dashed border-border flex items-center justify-center">
                    <span className="text-[10px] text-muted-foreground">Sin clases</span>
                  </div>
                ) : (
                  dayCls.map((cls) => (
                    <ClassCard key={cls.id} cls={cls} onClick={() => setSelectedClass(cls)} />
                  ))
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Summary row */}
      <div className="px-4 md:px-6 py-3 border-t border-border bg-card flex items-center gap-x-6 gap-y-1 text-xs text-muted-foreground flex-wrap">
        <span>
          <strong className="text-foreground">{filtered.length}</strong> clases esta semana
        </span>
        <span>
          <strong className="text-foreground">
            {filtered.reduce((a, c) => a + c.enrolled, 0)}
          </strong>{' '}
          reservas confirmadas
        </span>
        <span>
          <strong className="text-aviso-fuerte">
            {filtered.filter((c) => c.enrolled >= c.capacity).length}
          </strong>{' '}
          clases llenas
        </span>
        <span>
          <strong className="text-destructive-fuerte">
            {filtered.reduce((a, c) => a + c.waitlist, 0)}
          </strong>{' '}
          en listas de espera
        </span>
      </div>

      {/* Class detail modal */}
      {detalle && (
        <ClassDetailModal
          cls={detalle}
          onClose={() => setSelectedClass(null)}
          onEdit={(cls) => {
            setSelectedClass(null)
            setEditingClass(cls)
            setShowForm(true)
          }}
        />
      )}

      {showForm && <ClassFormModal cls={editingClass} onClose={() => setShowForm(false)} />}
    </div>
  )
}
