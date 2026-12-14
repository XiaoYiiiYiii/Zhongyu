-- 012 运单多行明细：一个运单可含多行（多个货主 / 多个批号）
CREATE TABLE IF NOT EXISTS waybill_items(
  id bigserial PRIMARY KEY,
  waybill_id bigint NOT NULL REFERENCES waybills(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  shipper_id bigint NOT NULL REFERENCES organizations(id),
  cargo_name text NOT NULL,
  specification text NOT NULL,
  batch_no text,
  pieces int NOT NULL,
  frames int NOT NULL DEFAULT 0,
  arrival_date date,
  batch_note text,
  is_backdated boolean NOT NULL DEFAULT false,
  baseline_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(waybill_id,line_no)
);
CREATE INDEX IF NOT EXISTS waybill_items_waybill_idx ON waybill_items(waybill_id);
CREATE INDEX IF NOT EXISTS waybill_items_batch_idx ON waybill_items(batch_no);

-- 来货记录关联到明细行；历史独立登记的记录保持 NULL（标注“独立登记”，继续参与基准计算）
ALTER TABLE cargo_arrivals ADD COLUMN IF NOT EXISTS waybill_item_id bigint REFERENCES waybill_items(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS cargo_arrivals_item_idx ON cargo_arrivals(waybill_item_id);

-- 现有运单每票补 1 行明细（首行沿用运单已有字段）
INSERT INTO waybill_items(waybill_id,line_no,shipper_id,cargo_name,specification,batch_no,pieces,frames,arrival_date,batch_note,is_backdated)
SELECT w.id,1,w.shipper_id,w.cargo_name,w.specification,w.batch_no,w.pieces,w.frames,w.arrival_date,w.batch_note,COALESCE(w.is_backdated,false)
FROM waybills w
WHERE NOT EXISTS(SELECT 1 FROM waybill_items wi WHERE wi.waybill_id=w.id);
