CREATE TABLE customers (
    id INTEGER PRIMARY KEY, name TEXT, email TEXT, city TEXT,
    status TEXT, orders INTEGER, joined_at DATE
);
INSERT INTO customers VALUES
    (1, 'Olivia Bennett', 'olivia.b@example.com', 'Portland', 'active', 18, '2024-03-12'),
    (2, 'Ethan Park', 'ethan.park@example.org', 'Seattle', 'active', 7, '2025-06-24'),
    (3, 'Maya Patel', 'maya.patel@example.com', 'Austin', 'pending', 0, '2026-12-09'),
    (4, 'Lucas Rivera', 'lucas.r@example.net', 'Denver', 'active', 24, '2024-09-05'),
    (5, 'Amelia Chen', 'amelia.chen@example.org', 'San Francisco', 'inactive', 3, '2025-02-17'),
    (6, 'Noah Williams', 'noah.w@example.com', 'Chicago', 'active', 12, '2025-08-21'),
    (7, 'Isabel Torres', 'isa.torres@example.net', 'Miami', 'active', 9, '2026-01-14'),
    (8, 'Julian Brooks', 'julian.b@example.com', 'Brooklyn', 'pending', 0, '2026-12-08'),
    (9, 'Sofia Anders', 'sofia.anders@example.org', 'Boston', 'active', 32, '2024-04-30'),
    (10, 'Theo Howard', 'theo.h@example.net', 'Nashville', 'inactive', 5, '2024-08-19'),
    (11, 'Zoe Okafor', 'zoe.okafor@example.com', 'Atlanta', 'active', 14, '2025-05-23'),
    (12, 'Oliver Grant', 'oliver.g@example.org', 'Salt Lake City', 'active', 6, '2026-07-11'),
    (13, 'Ava Sullivan', 'ava.s@example.net', 'Philadelphia', 'active', 21, '2024-05-02'),
    (14, 'Kai Tanaka', 'kai.tanaka@example.com', 'Los Angeles', 'inactive', 2, '2025-01-28'),
    (15, 'Nina Ramos', 'nina.ramos@example.org', 'Austin', 'active', 8, '2025-10-15'),
    (16, 'Arjun Desai', 'arjun.d@example.com', 'Chicago', 'active', 40, '2024-01-19'),
    (17, 'Maeve Kelly', 'maeve.k@example.net', 'Seattle', 'pending', 0, '2026-12-03'),
    (18, 'Hugo Silva', 'hugo.silva@example.com', 'San Diego', 'active', 11, '2025-12-02'),
    (19, 'Chloe Martin', 'chloe.m@example.org', 'New York', 'active', 16, '2024-07-16'),
    (20, 'Caleb Foster', 'caleb.f@example.net', 'Phoenix', 'inactive', 1, '2025-11-04'),
    (21, 'Elena Russo', 'elena.russo@example.com', 'Boston', 'active', 28, '2024-02-29'),
    (22, 'Jamal Reed', 'jamal.reed@example.org', 'Portland', 'active', 4, '2026-08-22'),
    (23, 'Lily Nguyen', 'lily.n@example.com', 'Denver', 'active', 17, '2025-04-06'),
    (24, 'Oscar Lin', 'oscar.lin@example.net', 'Oakland', 'pending', 0, '2026-12-07'),
    (25, 'Grace Walker', 'grace.w@example.org', 'Minneapolis', 'active', 10, '2025-07-19'),
    (26, 'Felix Weber', 'felix.weber@example.com', 'New York', 'inactive', 6, '2024-12-13'),
    (27, 'Aisha Ali', 'aisha.ali@example.net', 'Atlanta', 'active', 13, '2025-08-07'),
    (28, 'Leo Carter', 'leo.carter@example.com', 'Detroit', 'active', 25, '2024-09-28'),
    (29, 'Vera Novak', 'vera.n@example.org', 'Chicago', 'active', 3, '2026-10-05'),
    (30, 'Miles Young', 'miles.y@example.net', 'Houston', 'inactive', 0, '2025-06-01'),
    (31, 'Leila Haddad', 'leila.h@example.com', 'Miami', 'active', 19, '2024-06-17'),
    (32, 'Owen Scott', 'owen.scott@example.org', 'Columbus', 'active', 8, '2026-03-15'),
    (33, 'Rosa Diaz', 'rosa.diaz@example.net', 'San Diego', 'pending', 0, '2026-12-01'),
    (34, 'Isaac Morris', 'isaac.m@example.com', 'Seattle', 'active', 33, '2024-02-11'),
    (35, 'Yuna Kim', 'yuna.kim@example.org', 'Portland', 'active', 5, '2026-04-27'),
    (36, 'Daniel Ortiz', 'daniel.o@example.net', 'Dallas', 'inactive', 9, '2024-03-06'),
    (37, 'Freya West', 'freya.west@example.com', 'Denver', 'active', 15, '2025-09-10'),
    (38, 'Ravi Mehta', 'ravi.mehta@example.org', 'San Jose', 'active', 23, '2024-11-12'),
    (39, 'Imani Bell', 'imani.b@example.net', 'Brooklyn', 'active', 6, '2026-02-26'),
    (40, 'Finn Walsh', 'finn.walsh@example.com', 'Boston', 'pending', 0, '2026-12-04'),
    (41, 'Hannah Blake', 'hannah.b@example.org', 'Austin', 'active', 2, '2026-09-24'),
    (42, 'Nico Costa', 'nico.costa@example.net', 'Miami', 'active', 31, '2024-08-01'),
    (43, 'Tessa Morgan', 'tessa.m@example.com', 'Philadelphia', 'inactive', 4, '2025-03-08'),
    (44, 'Sam Ellis', 'sam.ellis@example.org', 'Detroit', 'active', 20, '2024-12-21'),
    (45, 'June Nakamura', 'june.n@example.net', 'San Francisco', 'active', 9, '2025-10-29'),
    (46, 'Marcus Hill', 'marcus.hill@example.com', 'Dallas', 'active', 12, '2025-12-18'),
    (47, 'Ana Reyes', 'ana.reyes@example.org', 'Phoenix', 'pending', 0, '2026-12-06'),
    (48, 'Adrian James', 'adrian.j@example.net', 'New York', 'active', 29, '2024-05-15');

CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT);
INSERT INTO categories VALUES (1, 'Stationery'), (2, 'Desk accessories'), (3, 'Bags'), (4, 'Drinkware');

CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT, city TEXT);
INSERT INTO suppliers VALUES (1, 'Paper Trail', 'Portland'), (2, 'Forma Studio', 'Chicago'),
    (3, 'North Loom', 'Seattle'), (4, 'Kiln Works', 'Denver');

CREATE TABLE products (
    id INTEGER PRIMARY KEY, name TEXT, category_id INTEGER REFERENCES categories,
    supplier_id INTEGER REFERENCES suppliers, price_cents INTEGER
);
INSERT INTO products VALUES
    (1, 'Dot grid journal', 1, 1, 1800), (2, 'Brass pen tray', 2, 2, 3200),
    (3, 'Market tote', 3, 3, 2400), (4, 'Stoneware mug', 4, 4, 2800),
    (5, 'Pocket notebook', 1, 1, 800), (6, 'Walnut bookends', 2, 2, 5600),
    (7, 'Canvas pencil case', 3, 3, 1650), (8, 'Espresso cup', 4, 4, 1450),
    (9, 'Weekly planner', 1, 1, 2200), (10, 'Felt desk mat', 2, 3, 3900),
    (11, 'Laptop sleeve', 3, 3, 4200), (12, 'Ceramic tumbler', 4, 4, 2150);

CREATE TABLE warehouses (id INTEGER PRIMARY KEY, city TEXT, region TEXT);
INSERT INTO warehouses VALUES (1, 'Reno', 'West'), (2, 'Pittsburgh', 'East');

CREATE TABLE inventory (
    product_id INTEGER REFERENCES products, warehouse_id INTEGER REFERENCES warehouses,
    on_hand INTEGER, PRIMARY KEY (product_id, warehouse_id)
);
INSERT INTO inventory SELECT p.id, w.id, (p.id * 31 + w.id * 13) % 97 FROM products p CROSS JOIN warehouses w;

CREATE TABLE orders (
    id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers,
    placed_at DATE, status TEXT, total_cents INTEGER
);
WITH RECURSIVE sequence(n) AS (
    VALUES (1) UNION ALL SELECT n + 1 FROM sequence WHERE n < 40
), purchases AS (
    SELECT c.id, date(c.joined_at, '+' || CAST(
        (julianday('2026-12-10') - julianday(c.joined_at)) * n /
        (c.orders + CASE WHEN c.status = 'inactive' THEN 8 ELSE 0.1 * (c.id % 5) END)
        AS INTEGER) || ' days') AS placed
    FROM customers c JOIN sequence ON n <= c.orders
)
INSERT INTO orders (customer_id, placed_at, status)
SELECT id, placed, CASE WHEN placed >= '2026-12-09' THEN 'processing'
    WHEN placed >= '2026-12-05' THEN 'shipped' ELSE 'delivered' END
FROM purchases ORDER BY placed, id;

CREATE TABLE order_items (
    order_id INTEGER REFERENCES orders, product_id INTEGER REFERENCES products,
    quantity INTEGER, unit_price_cents INTEGER, PRIMARY KEY (order_id, product_id)
);
INSERT INTO order_items
SELECT o.id, p.id, 1 + (o.id + p.id) % 3, p.price_cents
FROM orders o JOIN products p ON p.id = 1 + o.id % 12
    OR (o.id % 3 = 0 AND p.id = 1 + (o.id + 5) % 12);
UPDATE orders SET total_cents = (SELECT sum(quantity * unit_price_cents) FROM order_items WHERE order_id = orders.id);

CREATE TABLE payments (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders, method TEXT, amount_cents INTEGER);
INSERT INTO payments (order_id, method, amount_cents)
SELECT id, CASE id % 4 WHEN 0 THEN 'PayPal' WHEN 1 THEN 'Apple Pay' ELSE 'Card' END, total_cents FROM orders;

CREATE TABLE shipments (
    id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders,
    warehouse_id INTEGER REFERENCES warehouses, shipped_at DATE, delivered_at DATE
);
INSERT INTO shipments (order_id, warehouse_id, shipped_at, delivered_at)
SELECT id, 1 + customer_id % 2, date(placed_at, '+1 day'),
    CASE WHEN status = 'delivered' THEN date(placed_at, '+5 days') END
FROM orders WHERE status <> 'processing';

CREATE TABLE reviews (
    id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers,
    product_id INTEGER REFERENCES products, rating INTEGER, posted_at DATE
);
INSERT INTO reviews (customer_id, product_id, rating, posted_at)
SELECT customer_id, product_id, 3 + o.id % 3, date(placed_at, '+8 days')
FROM orders o JOIN order_items i ON o.id = i.order_id
WHERE o.id % 7 = 0 AND placed_at <= '2026-12-02';

CREATE VIEW customer_spend AS
SELECT c.id, c.name, count(o.id) AS order_count, coalesce(sum(o.total_cents), 0) / 100.0 AS spent,
    max(o.placed_at) AS last_order
FROM customers c LEFT JOIN orders o ON c.id = o.customer_id GROUP BY c.id;

CREATE VIEW monthly_sales AS
SELECT strftime('%Y-%m', placed_at) AS month, count(*) AS order_count,
    sum(total_cents) / 100.0 AS revenue, round(avg(total_cents) / 100.0, 2) AS average_order
FROM orders GROUP BY month ORDER BY month DESC;
