WITH inserted_skus AS (
  INSERT INTO inventory (sku_id, sku_code, name, on_hand)
  VALUES
    (1, 'OFW-101', 'Canvas Tote', 48),
    (2, 'OFW-102', 'Travel Tumbler', 32),
    (3, 'OFW-103', 'Pocket Notebook', 1),
    (4, 'OFW-104', 'Desk Organizer', 18),
    (5, 'OFW-105', 'Cable Pouch', 24),
    (6, 'OFW-106', 'Packing Cube', 12),
    (7, 'OFW-107', 'Luggage Tag', 0),
    (8, 'OFW-108', 'Document Sleeve', 35)
  ON CONFLICT (sku_id) DO NOTHING
  RETURNING sku_id, on_hand
)
INSERT INTO stock_movements (sku_id, kind, on_hand_delta, reserved_delta, created_at)
SELECT sku_id, 'OPENING', on_hand, 0, '2026-01-01T00:00:00Z'
FROM inserted_skus ORDER BY sku_id;
