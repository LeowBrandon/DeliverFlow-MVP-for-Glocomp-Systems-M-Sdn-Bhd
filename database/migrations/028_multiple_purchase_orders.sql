-- Canonical array; keep the original scalar as a compatibility projection.
-- Never rewrite approval/POD/notification JSON snapshots.
ALTER TABLE delivery_requests ADD COLUMN po_numbers TEXT[] NOT NULL DEFAULT '{}';
UPDATE delivery_requests SET po_numbers=ARRAY[po_number] WHERE po_number IS NOT NULL;

CREATE FUNCTION normalize_purchase_orders(values_in TEXT[]) RETURNS TEXT[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE result TEXT[];
BEGIN
    IF values_in IS NULL OR cardinality(values_in)>50
       OR (cardinality(values_in)>0 AND (array_ndims(values_in)<>1 OR array_lower(values_in,1)<>1))
       OR EXISTS (SELECT 1 FROM unnest(values_in) p WHERE p IS NULL OR length(btrim(p)) NOT BETWEEN 1 AND 100) THEN
        RAISE EXCEPTION 'Invalid Glocomp purchase order list' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(array_agg(p ORDER BY first_pos),'{}') INTO result FROM (
        SELECT DISTINCT ON (lower(btrim(p))) btrim(p) AS p,pos AS first_pos
        FROM unnest(values_in) WITH ORDINALITY AS entries(p,pos)
        ORDER BY lower(btrim(p)),pos
    ) unique_orders;
    RETURN result;
END $$;

CREATE FUNCTION sync_purchase_order_projection() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE from_scalar BOOLEAN:=FALSE;
BEGIN
    IF TG_OP='INSERT' THEN
        from_scalar:=cardinality(NEW.po_numbers)=0 AND NEW.po_number IS NOT NULL;
    ELSE
        from_scalar:=NEW.po_numbers IS NOT DISTINCT FROM OLD.po_numbers AND NEW.po_number IS DISTINCT FROM OLD.po_number;
    END IF;
    IF from_scalar THEN
        NEW.po_numbers:=CASE WHEN NEW.po_number IS NULL THEN '{}'::text[] ELSE ARRAY[NEW.po_number] END;
    END IF;
    NEW.po_numbers:=normalize_purchase_orders(NEW.po_numbers);
    IF TG_OP='INSERT' AND NOT from_scalar AND NEW.po_number IS NOT NULL
       AND NEW.po_number IS DISTINCT FROM NEW.po_numbers[1] THEN
        RAISE EXCEPTION 'Conflicting purchase order fields' USING ERRCODE='23514';
    END IF;
    NEW.po_number:=NEW.po_numbers[1];
    RETURN NEW;
END $$;

CREATE TRIGGER sync_request_purchase_orders
BEFORE INSERT OR UPDATE OF po_number,po_numbers ON delivery_requests
FOR EACH ROW EXECUTE FUNCTION sync_purchase_order_projection();
ALTER TABLE delivery_requests ADD CONSTRAINT request_purchase_orders_canonical
    CHECK (po_numbers=normalize_purchase_orders(po_numbers) AND po_number IS NOT DISTINCT FROM po_numbers[1]);
