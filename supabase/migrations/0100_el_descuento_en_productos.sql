-- ============================================================
-- 0100 — El descuento a mano en la venta de productos
--
-- EL PEDIDO (el estudio, vía Matías, 28/12)
--
-- "¿Podrían agregarme en la parte de productos para hacer un descuento
-- del 20%?" Y a la pregunta de si fijo o escrito en cada venta: "A mano!"
--
-- LA REGLA
--
-- El descuento sale ENTERO de la parte del estudio. Lo definió Matías el
-- 28/12: "sólo lo que afecta es a su ingreso". Al proveedor se le rinde lo
-- mismo que sin descuento. Un producto de $30.000 en efectivo al 30%, con
-- 20% de descuento: se cobran $24.000, proveedor $21.000, estudio $3.000.
--
-- La fórmula de la 0092 no cambia (proveedor = base − % de la base;
-- estudio = cobrado − proveedor). Lo que cambia es que la base se toma del
-- precio de LISTA y el descuento se aplica después, sobre lo cobrado. Vale
-- también para un proveedor que cobra "sobre lo cobrado": sin esto, con él
-- el descuento se repartiría entre los dos.
--
-- EL TOPE sale solo: no se puede cobrar menos de lo que hay que darle al
-- proveedor. En efectivo y al 30%, hasta 30%; con tarjeta, algo más,
-- porque el recargo es del estudio. La base corta y dice cuál es el máximo.
--
-- El precio con descuento se redondea al peso, PARA ARRIBA: para abajo, el
-- descuento máximo que anuncia el mensaje podría quedar unos centavos por
-- debajo de lo del proveedor y rechazarse igual.
--
-- LO QUE NO SE TOCA
--
--   · El precio lo sigue poniendo la base. Del navegador llega el
--     porcentaje, nunca el monto; `p_precio_esperado` sigue siendo el
--     precio de lista que vio quien vende.
--   · Las ventas ya hechas: las columnas nuevas quedan nulas y la vista
--     las completa (sin descuento, la lista es lo cobrado).
--   · La caja, la rendición y las anulaciones: suman `amount` y
--     `parte_proveedor`, que ya salen bien.
--   · Los permisos: descuenta quien vende (`inventario.vender`). Queda en
--     la venta el porcentaje y quién la hizo.
--
-- ORDEN: da igual antes o después del deploy. La pantalla no muestra el
-- campo hasta que esto corre, y la vieja vende igual con la base nueva.
--
-- Ejecutar completo en el SQL Editor del dashboard de Supabase.
-- REQUIERE la 0092.
-- ============================================================

begin;

set local lock_timeout = '5s';

-- ------------------------------------------------------------
-- 0. EL CHEQUEO ANTES DE TOCAR NADA
--
-- La función de la venta se reemplaza entera: si la de la base no es la de
-- la 0092, se perdería lo que tenga de distinto.
-- ------------------------------------------------------------

do $$
declare
  v_vieja regprocedure := to_regprocedure('public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text)');
  v_nueva regprocedure := to_regprocedure('public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text, numeric)');
begin
  if v_vieja is null and v_nueva is null then
    raise exception 'No está vender_producto como la dejó la 0092. Revisar si corrió. No se tocó nada.';
  end if;
  if v_vieja is not null and
     (select md5(btrim(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))
        from pg_proc p where p.oid = v_vieja) <> '6512ffa83a50267d9c39f2c7d8ba1bae' then
    raise exception 'vender_producto no es la de la 0092: alguien la cambió. No se tocó nada.';
  end if;
end
$$;

-- ------------------------------------------------------------
-- 1. La foto de la venta: el precio de lista y el descuento
-- ------------------------------------------------------------

alter table public.ventas_productos
  add column if not exists precio_lista numeric(14, 2),
  add column if not exists descuento_pct numeric(5, 2);

comment on column public.ventas_productos.precio_lista is
  'El precio unitario antes del descuento (0100). Nulo si se vendió sin descuento.';
comment on column public.ventas_productos.descuento_pct is
  'El porcentaje que escribió quien vendió (0100). Sale de la parte del estudio. Nulo si no hubo.';

-- O están los dos o no está ninguno, y lo cobrado sale de esa cuenta.
alter table public.ventas_productos drop constraint if exists venta_descuento_regla;
alter table public.ventas_productos add constraint venta_descuento_regla check (
  (precio_lista is null and descuento_pct is null)
  or (precio_lista is not null and descuento_pct is not null
      and descuento_pct > 0 and descuento_pct < 100
      and precio_unitario = ceil(precio_lista * (100 - descuento_pct) / 100)));

-- La de la 0092, con un cambio: "sobre lo cobrado" es sobre el precio sin
-- descuento.
alter table public.ventas_productos drop constraint if exists venta_reparto_regla;
alter table public.ventas_productos add constraint venta_reparto_regla check (
  comision_sobre is null or (
    comision_sobre in ('efectivo', 'cobrado')
    and precio_base > 0
    and dato_nombre is not null and btrim(dato_nombre) <> ''
    and (comision_sobre <> 'cobrado' or precio_base = coalesce(precio_lista, precio_unitario))
    and parte_proveedor = precio_base * cantidad - round(precio_base * cantidad * pct_estudio / 100, 2)));

-- ------------------------------------------------------------
-- 2. La venta
--
-- La de la 0092 más `p_descuento` y dos columnas en lo que devuelve, todo
-- al final. La firma vieja se borra acá mismo: si convivieran, PostgREST
-- no sabría a cuál llamar y el mostrador no podría vender.
-- ------------------------------------------------------------

drop function if exists public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text);

create or replace function public.vender_producto(
  p_producto  uuid,
  p_cantidad  int,
  p_aroma     text,
  p_method    text,
  p_student   uuid default null,
  p_comprador text default '',
  p_notas     text default '',
  p_idem      uuid default null,
  p_precio_esperado numeric default null,
  p_letra     text default null,
  p_descuento numeric default null
)
returns table (
  venta_id uuid, numero bigint, cobrado numeric, precio_unitario numeric, cantidad int,
  parte_estudio numeric, parte_proveedor numeric, medio text, cuenta text,
  stock_restante int, paid_at timestamptz, repetida boolean,
  letra text, dato text, dato_nombre text, precio_base numeric, comision_sobre text,
  precio_lista numeric, descuento_pct numeric
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_p      record;
  v_prov   record;
  v_pm     record;
  v_precio numeric(14, 2);
  v_lista  numeric(14, 2);
  v_pct    numeric(5, 2);
  v_base   numeric(14, 2);
  v_total  numeric(14, 2);
  v_est    numeric(14, 2);
  v_prv    numeric(14, 2);
  v_aroma  text := btrim(regexp_replace(coalesce(p_aroma, ''), '\s+', ' ', 'g'));
  v_letra  text := nullif(upper(btrim(coalesce(p_letra, ''))), '');
  v_comp   text := btrim(regexp_replace(coalesce(p_comprador, ''), '\s+', ' ', 'g'));
  v_que    text;
  v_cuenta uuid;
  v_ahora  timestamptz := now();
  v_v      public.ventas_productos;
begin
  if not public.can('inventario.vender') then
    raise exception 'No tenés permiso para vender productos.';
  end if;
  if p_cantidad is null or p_cantidad < 1 then
    raise exception 'La cantidad tiene que ser al menos 1.';
  end if;
  -- Cero es "sin descuento". El 100 no entra: no es una venta, y al
  -- proveedor hay que pagarle igual.
  if p_descuento < 0 or p_descuento >= 100 then
    raise exception 'El descuento tiene que ser un porcentaje entre 0 y 99.';
  end if;
  v_pct := nullif(round(p_descuento, 2), 0);

  select * into v_p from public.productos pp where pp.id = p_producto for update;
  if not found then
    raise exception 'Ese producto no existe.';
  end if;

  if p_idem is not null then
    select * into v_v from public.ventas_productos v where v.idem = p_idem;
    if found then
      -- La misma llave con otro producto no es un reintento: es un error
      -- del navegador (la 0090 ya cortaba acá).
      if v_v.producto_id <> p_producto then
        raise exception 'Ese cobro ya se registró con otro producto. Cerrá la venta y volvé a abrirla.';
      end if;
      -- Con el mismo producto se devuelve la venta ya hecha AUNQUE ahora
      -- lleguen otra letra, otro dato, otro medio u otra cantidad. Después
      -- de una respuesta perdida, lo más probable es que se haya corregido
      -- un código mal escrito o que la tarjeta no pasara: cortar con error
      -- invitaba a cobrar de nuevo la misma pieza (stock y caja dobles), y
      -- la pantalla vieja quedaba trabada con esa llave. Una llave, una
      -- venta como mucho. El comprobante no miente porque se arma con lo
      -- que devuelve esto (letra, dato, medio, cantidad registrados), y la
      -- pantalla avisa si no coincide con lo elegido: corregirlo es anular
      -- esa venta, que es de admin.
      return query
        select v_v.id, v_v.numero, v_v.amount, v_v.precio_unitario, v_v.cantidad,
               v_v.parte_estudio, v_v.parte_proveedor,
               coalesce((select pm.name from public.payment_methods pm where pm.code = v_v.method), v_v.method),
               (select a.name from public.accounts a where a.id = v_v.account_id),
               v_p.stock, v_v.paid_at, true,
               v_v.letra, v_v.aroma, coalesce(v_v.dato_nombre, 'Aroma'),
               coalesce(v_v.precio_base, v_v.precio_unitario), coalesce(v_v.comision_sobre, 'cobrado'),
               coalesce(v_v.precio_lista, v_v.precio_unitario), coalesce(v_v.descuento_pct, 0);
      return;
    end if;
  end if;

  -- Sin género ni número: el dato puede ser "Aroma", "Código" o lo que el
  -- estudio le ponga al producto.
  if v_aroma = '' then
    raise exception 'Falta completar «%» antes de cobrar.', v_p.dato_venta;
  end if;
  if length(v_aroma) > 60 then
    raise exception '«%» es demasiado largo (hasta 60 letras).', v_p.dato_venta;
  end if;
  if not v_p.precio_por_letra and v_letra is not null then
    raise exception '% no se vende por letra: el precio sale de su lista.', v_p.nombre;
  end if;
  if v_p.precio_por_letra and v_letra is null then
    raise exception 'Falta elegir la letra de la etiqueta.';
  end if;

  if not v_p.active then
    raise exception '% está dado de baja: no se vende.', v_p.nombre;
  end if;
  if v_p.proveedor_id is null then
    raise exception '% no tiene proveedor cargado. Pedile a quien administra que lo complete en Productos: sin proveedor no queda a quién rendirle la venta.', v_p.nombre;
  end if;
  if v_p.stock < p_cantidad then
    raise exception 'Quedan % de %: no alcanza para vender %.', v_p.stock, v_p.nombre, p_cantidad;
  end if;

  select * into v_prov from public.proveedores pr where pr.id = v_p.proveedor_id;

  select * into v_pm from public.payment_methods pm where pm.code = p_method;
  if not found then
    raise exception 'Ese medio de pago no existe.';
  end if;
  if not v_pm.active then
    raise exception '% está dado de baja como medio de pago.', v_pm.name;
  end if;
  if not v_pm.is_manual then
    raise exception '% se acredita solo: no se cobra desde el mostrador.', v_pm.name;
  end if;

  -- El precio para ese medio, tal cual: de la lista por letra del
  -- proveedor o de la del producto. No se aplica el ajuste_pct del medio:
  -- los precios por medio los dio el estudio.
  if v_p.precio_por_letra then
    select pl.precio into v_precio from public.proveedor_letras pl
     where pl.proveedor_id = v_p.proveedor_id and pl.letra = v_letra and pl.method = p_method;
    if v_precio is null then
      if not exists (select 1 from public.proveedor_letras pl
                      where pl.proveedor_id = v_p.proveedor_id and pl.letra = v_letra) then
        raise exception 'La letra % no está en la lista de %.', v_letra, v_prov.nombre;
      end if;
      raise exception 'La letra % no tiene precio en %.', v_letra, v_pm.name;
    end if;
    v_que := v_p.nombre || ' (letra ' || v_letra || ')';
  else
    select pp.precio into v_precio from public.producto_precios pp
     where pp.producto_id = p_producto and pp.method = p_method;
    if v_precio is null then
      raise exception '% no tiene precio en %.', v_p.nombre, v_pm.name;
    end if;
    v_que := v_p.nombre;
  end if;
  if p_precio_esperado is not null and round(p_precio_esperado, 2) <> v_precio then
    raise exception 'El precio de % en % cambió: ahora es %. Revisalo con quien compra y volvé a cobrar.',
      v_que, v_pm.name, public.pesos(v_precio);
  end if;

  -- La base de la parte del estudio: lo cobrado, o el precio de efectivo
  -- de la misma pieza, según el proveedor.
  if v_prov.comision_sobre = 'efectivo' and p_method <> 'efectivo' then
    if v_p.precio_por_letra then
      select pl.precio into v_base from public.proveedor_letras pl
       where pl.proveedor_id = v_p.proveedor_id and pl.letra = v_letra and pl.method = 'efectivo';
      if v_base is null then
        raise exception 'La letra % de % no tiene precio en efectivo, y la parte del estudio se calcula sobre ese precio. Pedile a quien administra que lo cargue.',
          v_letra, v_prov.nombre;
      end if;
    else
      select pp.precio into v_base from public.producto_precios pp
       where pp.producto_id = p_producto and pp.method = 'efectivo';
      if v_base is null then
        raise exception '% no tiene precio en efectivo, y la parte del estudio se calcula sobre ese precio. Pedile a quien administra que lo cargue.',
          v_p.nombre;
      end if;
    end if;
  else
    v_base := v_precio;
  end if;

  if p_student is not null then
    select s.name into v_comp from public.students s where s.id = p_student;
    if not found then
      raise exception 'No se encontró la ficha de ese cliente.';
    end if;
  end if;

  -- El descuento, recién acá: la base del proveedor ya quedó tomada del
  -- precio de lista, así que lo que se descuenta sale del estudio.
  if v_pct is not null then
    v_lista  := v_precio;
    v_precio := ceil(v_lista * (100 - v_pct) / 100);
  end if;

  v_total := v_precio * p_cantidad;
  select r.parte_estudio, r.parte_proveedor into v_est, v_prv
    from public.reparto_de_venta(v_total, v_base * p_cantidad, v_prov.pct_estudio) r;
  if v_pct is not null and v_prv > v_total and v_prv <= v_lista * p_cantidad then
    raise exception 'Con % de descuento se cobrarían % y al proveedor le tocan %. El descuento máximo de % en % es %.',
      replace(trim_scale(v_pct)::text, '.', ',') || '%', public.pesos(v_total), public.pesos(v_prv),
      v_que, v_pm.name, floor((v_lista * p_cantidad - v_prv) * 100 / (v_lista * p_cantidad))::text || '%';
  end if;
  -- Un medio más barato que el efectivo dejaría al estudio en negativo.
  if v_prv > v_total then
    raise exception '% en % sale %, menos que en efectivo (%): al proveedor le tocaría más de lo cobrado. Revisá los precios, o en el proveedor cambiá sobre qué se calcula la parte del estudio.',
      v_que, v_pm.name, public.pesos(v_precio), public.pesos(v_base);
  end if;
  -- La cuenta del medio, como los cobros desde la 0074. Sin cuenta
  -- configurada cae en "A imputar", igual que un cobro.
  v_cuenta := coalesce(v_pm.default_account_id, 'a0000000-0000-4000-8000-000000000009');

  insert into public.ventas_productos (
    producto_id, producto_nombre, proveedor_id, proveedor_nombre, aroma, cantidad,
    precio_unitario, amount, pct_estudio, parte_estudio, parte_proveedor,
    method, account_id, paid_at, paid_date, student_id, comprador_nombre, notas, idem, vendido_por,
    letra, dato_nombre, precio_base, comision_sobre, precio_lista, descuento_pct
  ) values (
    p_producto, v_p.nombre, v_prov.id, v_prov.nombre, v_aroma, p_cantidad,
    v_precio, v_total, v_prov.pct_estudio, v_est, v_prv,
    p_method, v_cuenta, v_ahora, (v_ahora at time zone 'America/Argentina/Buenos_Aires')::date,
    p_student, left(coalesce(v_comp, ''), 80), btrim(coalesce(p_notas, '')), p_idem, auth.uid(),
    v_letra, v_p.dato_venta, v_base, v_prov.comision_sobre, v_lista, v_pct
  ) returning * into v_v;

  update public.productos pp set stock = pp.stock - p_cantidad where pp.id = p_producto;
  insert into public.stock_movimientos (producto_id, at, tipo, cantidad, stock_resultante, venta_id, created_by)
  values (p_producto, v_ahora, 'venta', -p_cantidad, v_p.stock - p_cantidad, v_v.id, auth.uid());

  return query
    select v_v.id, v_v.numero, v_v.amount, v_v.precio_unitario, v_v.cantidad,
           v_v.parte_estudio, v_v.parte_proveedor, v_pm.name,
           (select a.name from public.accounts a where a.id = v_cuenta),
           v_p.stock - p_cantidad, v_v.paid_at, false,
           v_v.letra, v_v.aroma, v_v.dato_nombre, v_v.precio_base, v_v.comision_sobre,
           coalesce(v_v.precio_lista, v_v.precio_unitario), coalesce(v_v.descuento_pct, 0);
end;
$$;

revoke all on function public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text, numeric) from public, anon;
grant execute on function public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text, numeric) to authenticated;

-- ------------------------------------------------------------
-- 3. La vista de ventas
--
-- Las dos columnas nuevas al final. El WITH es obligatorio: sin él,
-- `create or replace view` le borra security_invoker y la vista pasaría a
-- saltearse las políticas.
-- ------------------------------------------------------------

create or replace view public.ventas_productos_estado
with (security_invoker = on) as
select v.id, v.numero, v.paid_at, v.paid_date, v.producto_id, v.producto_nombre,
       v.proveedor_id, v.proveedor_nombre, v.aroma, v.cantidad, v.precio_unitario,
       v.amount, v.pct_estudio, v.parte_estudio, v.parte_proveedor,
       v.method, coalesce(pm.name, v.method) as medio, v.account_id,
       v.student_id, v.comprador_nombre, v.notas, v.vendido_por,
       pr.full_name as vendido_por_nombre, v.created_at,
       v.status, v.void_reason, v.anulado_por, v.anulado_at,
       r.rendicion_id,
       case when v.status = 'anulado' then 'anulada'
            when r.rendicion_id is not null then 'rendida'
            -- Con la parte del estudio en 100% no hay nada que rendirle a
            -- nadie: sin esto quedaría "a rendir" para siempre por $0.
            when v.parte_proveedor = 0 then 'sin_parte'
            else 'a_rendir' end as estado,
       v.letra,
       -- Antes de la 0092 el dato siempre fue el aroma y la base siempre
       -- fue lo cobrado: completar así es exacto, no una suposición.
       coalesce(v.dato_nombre, 'Aroma')           as dato_nombre,
       coalesce(v.precio_base, v.precio_unitario) as precio_base,
       coalesce(v.comision_sobre, 'cobrado')      as comision_sobre,
       -- Sin descuento, el precio de lista es el que se cobró.
       coalesce(v.precio_lista, v.precio_unitario) as precio_lista,
       coalesce(v.descuento_pct, 0)                as descuento_pct
  from public.ventas_productos v
  left join public.payment_methods pm on pm.code = v.method
  left join public.profiles pr on pr.id = v.vendido_por
  left join lateral (select public.venta_rendida(v.id) as rendicion_id) r on true;

revoke all on public.ventas_productos_estado from public, anon, authenticated;
grant select on public.ventas_productos_estado to authenticated;

-- ------------------------------------------------------------
-- 4. Las comprobaciones
-- ------------------------------------------------------------

do $$
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'vender_producto') <> 1 then
    raise exception 'Quedó más de una vender_producto. No se tocó nada.';
  end if;
  if has_function_privilege('anon', 'public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text, numeric)', 'execute') then
    raise exception 'vender_producto quedó abierta sin sesión. No se tocó nada.';
  end if;
  if not exists (select 1 from pg_class c
                  where c.oid = 'public.ventas_productos_estado'::regclass
                    and 'security_invoker=on' = any (c.reloptions)) then
    raise exception 'La vista de ventas perdió security_invoker. No se tocó nada.';
  end if;
  if (select count(*) from public.perm_diff()) <> 0 then
    raise exception 'perm_diff no da cero. No se tocó nada.';
  end if;
end
$$;

notify pgrst, 'reload schema';

commit;

-- Cómo queda un 20% en efectivo, con los precios y proveedores de hoy. La
-- columna `proveedor` tiene que ser la misma que sin descuento.
select p.nombre as producto, pp.precio as lista,
       ceil(pp.precio * 0.8) as con_20,
       r.parte_proveedor as proveedor,
       ceil(pp.precio * 0.8) - r.parte_proveedor as estudio,
       floor((pp.precio - r.parte_proveedor) * 100 / pp.precio)::text || '%' as descuento_maximo
  from public.productos p
  join public.proveedores pr on pr.id = p.proveedor_id
  join public.producto_precios pp on pp.producto_id = p.id and pp.method = 'efectivo'
  cross join lateral public.reparto_de_venta(pp.precio, pp.precio, pr.pct_estudio) r
 where p.active and not p.precio_por_letra
 order by p.nombre;

-- ============================================================
-- CÓMO SE USA
--
-- Productos → Vender → "Descuento (opcional)". Para ver los que hubo:
--
--   select numero, paid_date, producto_nombre, precio_lista, descuento_pct,
--          amount, parte_estudio, parte_proveedor
--     from public.ventas_productos where descuento_pct is not null
--    order by numero desc;
--
-- ------------------------------------------------------------
-- VUELTA ATRÁS (no toca políticas; las ventas con descuento quedan como
-- están, con su foto, y la vista y las reglas nuevas no molestan)
--
--   begin;
--   drop function if exists public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text, numeric);
--   -- acá, `create or replace function public.vender_producto(...)` tal
--   -- cual está en la 0092
--   revoke all on function public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text) from public, anon;
--   grant execute on function public.vender_producto(uuid, integer, text, text, uuid, text, text, uuid, numeric, text) to authenticated;
--   notify pgrst, 'reload schema';
--   commit;
-- ============================================================
