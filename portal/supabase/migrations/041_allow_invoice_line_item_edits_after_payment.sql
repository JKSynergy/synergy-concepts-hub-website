-- Allow invoice line items and totals to change after payments have been recorded.
-- Previously, triggers blocked any line-item or total change once a payment existed.
-- This change removes those guards so finance users can correct invoices.
-- Invoice status is not automatically recalculated by this migration; review it
-- manually after editing line items on an invoice that already has payments.

CREATE OR REPLACE FUNCTION public.invoices_compute_totals()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_subtotal numeric(12,2);
  v_tax numeric(12,2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.subtotal := 0;
    NEW.tax_amount := 0;
    NEW.total := 0;
    RETURN NEW;
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_subtotal
  FROM public.invoice_line_items WHERE invoice_id = NEW.id;
  v_tax := ROUND(v_subtotal * COALESCE(NEW.tax_rate, 0) / 100, 2);

  NEW.subtotal := v_subtotal;
  NEW.tax_amount := v_tax;
  NEW.total := v_subtotal + v_tax;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.line_items_before_write()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  NEW.amount := ROUND(NEW.quantity * NEW.unit_price, 2);
  RETURN NEW;
END;
$$;
