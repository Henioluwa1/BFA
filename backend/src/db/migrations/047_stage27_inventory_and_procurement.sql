-- Migration: 047_stage27_inventory_and_procurement.sql (MySQL/TiDB compatible mirror)
CREATE TABLE IF NOT EXISTS inventory_categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(60) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  supplier_code VARCHAR(50) NOT NULL UNIQUE,
  name VARCHAR(180) NOT NULL,
  contact_person VARCHAR(150) NULL,
  phone VARCHAR(60) NULL,
  email VARCHAR(191) NULL,
  address TEXT NULL,
  supplied_categories JSON NULL,
  payment_terms VARCHAR(100) NOT NULL DEFAULT 'NET_30',
  lead_time_days INT NOT NULL DEFAULT 3,
  tax_id VARCHAR(80) NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
  notes TEXT NULL,
  created_by_id INT NULL,
  updated_by_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_stores (
  id INT AUTO_INCREMENT PRIMARY KEY,
  store_code VARCHAR(50) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  store_type VARCHAR(30) NOT NULL DEFAULT 'PROPERTY_STORE',
  property_id INT NULL,
  department VARCHAR(80) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  sku VARCHAR(60) NOT NULL UNIQUE,
  name VARCHAR(180) NOT NULL,
  description TEXT NULL,
  category_code VARCHAR(60) NOT NULL,
  subcategory VARCHAR(80) NULL,
  item_type VARCHAR(40) NOT NULL DEFAULT 'CONSUMABLE',
  unit_of_measure VARCHAR(30) NOT NULL,
  min_stock_level DECIMAL(12, 3) NOT NULL DEFAULT 5,
  reorder_level DECIMAL(12, 3) NOT NULL DEFAULT 10,
  max_stock_level DECIMAL(12, 3) NULL,
  preferred_supplier_id INT NULL,
  unit_cost DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by_id INT NULL,
  updated_by_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_stock_balances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  item_id INT NOT NULL,
  store_id INT NOT NULL,
  quantity_on_hand DECIMAL(12, 3) NOT NULL DEFAULT 0,
  reserved_quantity DECIMAL(12, 3) NOT NULL DEFAULT 0,
  last_movement_at DATETIME NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_item_store (item_id, store_id)
);

CREATE TABLE IF NOT EXISTS inventory_ledger_movements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  movement_code VARCHAR(60) NOT NULL UNIQUE,
  idempotency_key VARCHAR(120) NULL UNIQUE,
  item_id INT NOT NULL,
  store_id INT NOT NULL,
  counterparty_store_id INT NULL,
  movement_type VARCHAR(40) NOT NULL,
  quantity_delta DECIMAL(12, 3) NOT NULL,
  previous_balance DECIMAL(12, 3) NOT NULL,
  resulting_balance DECIMAL(12, 3) NOT NULL,
  unit_cost DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  reference_type VARCHAR(50) NULL,
  reference_id INT NULL,
  reference_code VARCHAR(80) NULL,
  reason TEXT NULL,
  actor_user_id INT NULL,
  approved_by_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
