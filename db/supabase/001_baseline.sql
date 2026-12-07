CREATE TYPE public.order_status_history_changed_by_role_enum AS ENUM (
    'USER',
    'ADMIN',
    'SYSTEM',
    'PAYMENT_GATEWAY'
);
CREATE TABLE public.admin_audit_logs (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    "adminId" character varying NOT NULL,
    "adminEmail" character varying NOT NULL,
    action character varying NOT NULL,
    method character varying NOT NULL,
    path character varying NOT NULL,
    "resourceId" text,
    payload json,
    "prevValues" json,
    ip character varying NOT NULL,
    "userAgent" character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.brands (
    id integer NOT NULL,
    name character varying NOT NULL,
    slug character varying NOT NULL
);
CREATE SEQUENCE public.brands_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.brands_id_seq OWNED BY public.brands.id;
CREATE TABLE public.cart_items (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    user_id uuid NOT NULL,
    product_id uuid NOT NULL,
    size character varying NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    custom_name character varying,
    custom_number character varying,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.categories (
    id integer NOT NULL,
    name character varying NOT NULL,
    slug character varying NOT NULL
);
CREATE SEQUENCE public.categories_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.categories_id_seq OWNED BY public.categories.id;
CREATE TABLE public.contact_messages (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    name character varying NOT NULL,
    email character varying NOT NULL,
    phone character varying,
    subject character varying NOT NULL,
    message text NOT NULL,
    response text,
    status_id integer NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.coupon_user_usage (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    coupon_id uuid NOT NULL,
    user_id uuid NOT NULL,
    use_count integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.coupons (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    code character varying NOT NULL,
    discount_percentage integer NOT NULL,
    max_uses_per_user integer NOT NULL,
    max_uses_global integer,
    min_order_value_cents integer,
    max_discount_cents integer,
    first_order_only boolean DEFAULT false NOT NULL,
    min_items integer DEFAULT 1 NOT NULL,
    used_count integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.email_verifications (
    email character varying NOT NULL,
    code character varying(6) NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    is_verified boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.migrations (
    id integer NOT NULL,
    "timestamp" bigint NOT NULL,
    name character varying NOT NULL
);
CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;
CREATE TABLE public.notifications (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    user_id uuid NOT NULL,
    title character varying NOT NULL,
    content text NOT NULL,
    type character varying NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    link character varying,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.order_items (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    quantity integer NOT NULL,
    size character varying,
    custom_name character varying(50),
    custom_number character varying(10),
    unit_price bigint NOT NULL,
    total_price bigint NOT NULL,
    order_id uuid,
    product_id uuid
);
CREATE TABLE public.order_status_history (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    order_id uuid NOT NULL,
    from_status_id integer,
    to_status_id integer NOT NULL,
    changed_by_id character varying,
    changed_by_role public.order_status_history_changed_by_role_enum DEFAULT 'SYSTEM'::public.order_status_history_changed_by_role_enum NOT NULL,
    notes text,
    tracking_code character varying,
    tracking_url character varying,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.orders (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    guest_email character varying,
    phone character varying,
    coupon_id uuid,
    coupon_code character varying,
    discount_amount bigint DEFAULT '0'::bigint NOT NULL,
    total_amount bigint NOT NULL,
    currency character varying(3) NOT NULL,
    idempotency_key uuid NOT NULL,
    payment_id character varying,
    payment_method character varying,
    installments integer DEFAULT 1 NOT NULL,
    card_last_four character varying,
    status_id integer NOT NULL,
    tracking_code character varying,
    tracking_url character varying,
    shipped_at timestamp without time zone,
    delivered_at timestamp without time zone,
    cancelled_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    accepted_terms boolean DEFAULT false NOT NULL,
    ga_client_id character varying,
    fbp character varying,
    fbc character varying,
    ip_address character varying,
    user_agent character varying,
    user_id uuid
);
CREATE TABLE public.product_images (
    id integer NOT NULL,
    url character varying NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    product_id uuid
);
CREATE SEQUENCE public.product_images_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.product_images_id_seq OWNED BY public.product_images.id;
CREATE TABLE public.product_sizes (
    id integer NOT NULL,
    product_id uuid NOT NULL,
    size_id integer NOT NULL
);
CREATE SEQUENCE public.product_sizes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.product_sizes_id_seq OWNED BY public.product_sizes.id;
CREATE TABLE public.products (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    name character varying(255) NOT NULL,
    price_cents bigint NOT NULL,
    description text,
    currency character varying(3) NOT NULL,
    is_featured boolean DEFAULT false NOT NULL,
    is_customizable boolean DEFAULT false NOT NULL,
    deleted_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    category_id integer,
    brand_id integer
);
CREATE TABLE public.shipping_addresses (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    street character varying(255) NOT NULL,
    city character varying(100) NOT NULL,
    state character varying(2) NOT NULL,
    zip_code character varying(10) NOT NULL,
    number character varying(20) NOT NULL,
    reference character varying(255),
    neighborhood character varying(100),
    country character varying(60) DEFAULT 'Brasil'::character varying NOT NULL,
    order_id uuid
);
CREATE TABLE public.sizes (
    id integer NOT NULL,
    name character varying NOT NULL,
    type character varying NOT NULL
);
CREATE SEQUENCE public.sizes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.sizes_id_seq OWNED BY public.sizes.id;
CREATE TABLE public.status (
    id integer NOT NULL,
    name character varying NOT NULL,
    label character varying NOT NULL,
    type character varying NOT NULL
);
CREATE TABLE public.user_addresses (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    street character varying NOT NULL,
    city character varying NOT NULL,
    state character varying NOT NULL,
    zip_code character varying NOT NULL,
    number character varying NOT NULL,
    reference character varying,
    country character varying NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    user_id uuid
);
CREATE TABLE public.users (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    name character varying NOT NULL,
    email character varying NOT NULL,
    password_hash character varying NOT NULL,
    "isAdmin" boolean DEFAULT false NOT NULL,
    document character varying,
    phone character varying,
    accepted_terms boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    reset_password_code character varying,
    reset_password_expires_at timestamp without time zone
);
CREATE TABLE public.wishlists (
    id uuid DEFAULT extensions.uuid_generate_v4() NOT NULL,
    added_at timestamp without time zone DEFAULT now() NOT NULL,
    user_id uuid,
    product_id uuid
);
ALTER TABLE ONLY public.brands ALTER COLUMN id SET DEFAULT nextval('public.brands_id_seq'::regclass);
ALTER TABLE ONLY public.categories ALTER COLUMN id SET DEFAULT nextval('public.categories_id_seq'::regclass);
ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);
ALTER TABLE ONLY public.product_images ALTER COLUMN id SET DEFAULT nextval('public.product_images_id_seq'::regclass);
ALTER TABLE ONLY public.product_sizes ALTER COLUMN id SET DEFAULT nextval('public.product_sizes_id_seq'::regclass);
ALTER TABLE ONLY public.sizes ALTER COLUMN id SET DEFAULT nextval('public.sizes_id_seq'::regclass);
ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT "PK_005269d8574e6fac0493715c308" PRIMARY KEY (id);
ALTER TABLE ONLY public.products
    ADD CONSTRAINT "PK_0806c755e0aca124e67c0cf6d7d" PRIMARY KEY (id);
ALTER TABLE ONLY public.sizes
    ADD CONSTRAINT "PK_09ffc681886e25eb5ce3b319fab" PRIMARY KEY (id);
ALTER TABLE ONLY public.coupon_user_usage
    ADD CONSTRAINT "PK_0f3842470b83e98696f786fd025" PRIMARY KEY (id);
ALTER TABLE ONLY public.product_images
    ADD CONSTRAINT "PK_1974264ea7265989af8392f63a1" PRIMARY KEY (id);
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT "PK_19c3d021f81c5b1ff367bad6164" PRIMARY KEY (id);
ALTER TABLE ONLY public.categories
    ADD CONSTRAINT "PK_24dbc6126a28ff948da33e97d3b" PRIMARY KEY (id);
ALTER TABLE ONLY public.email_verifications
    ADD CONSTRAINT "PK_44e5cfea68f87243cad38bb1b1f" PRIMARY KEY (email);
ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "PK_6a72c3c0f683f6462415e653c3a" PRIMARY KEY (id);
ALTER TABLE ONLY public.cart_items
    ADD CONSTRAINT "PK_6fccf5ec03c172d27a28a82928b" PRIMARY KEY (id);
ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "PK_710e2d4957aa5878dfe94e4ac2f" PRIMARY KEY (id);
ALTER TABLE ONLY public.user_addresses
    ADD CONSTRAINT "PK_8abbeb5e3239ff7877088ffc25b" PRIMARY KEY (id);
ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT "PK_8c82d7f526340ab734260ea46be" PRIMARY KEY (id);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY (id);
ALTER TABLE ONLY public.brands
    ADD CONSTRAINT "PK_b0c437120b624da1034a81fc561" PRIMARY KEY (id);
ALTER TABLE ONLY public.contact_messages
    ADD CONSTRAINT "PK_b74f96eb2edd977ccfba6533293" PRIMARY KEY (id);
ALTER TABLE ONLY public.shipping_addresses
    ADD CONSTRAINT "PK_cced78984eddbbe24470f226692" PRIMARY KEY (id);
ALTER TABLE ONLY public.wishlists
    ADD CONSTRAINT "PK_d0a37f2848c5d268d315325f359" PRIMARY KEY (id);
ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT "PK_d7ea8864a0150183770f3e9a8cb" PRIMARY KEY (id);
ALTER TABLE ONLY public.admin_audit_logs
    ADD CONSTRAINT "PK_de7a8fc2fbb525484c71a86bb96" PRIMARY KEY (id);
ALTER TABLE ONLY public.status
    ADD CONSTRAINT "PK_e12743a7086ec826733f54e1d95" PRIMARY KEY (id);
ALTER TABLE ONLY public.order_status_history
    ADD CONSTRAINT "PK_e6c66d853f155531985fc4f6ec8" PRIMARY KEY (id);
ALTER TABLE ONLY public.coupon_user_usage
    ADD CONSTRAINT "UQ_28f6758e65a40017a2a7d275f7c" UNIQUE (coupon_id, user_id);
ALTER TABLE ONLY public.categories
    ADD CONSTRAINT "UQ_420d9f679d41281f282f5bc7d09" UNIQUE (slug);
ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "UQ_59d6b7756aeb6cbb43a093d15a1" UNIQUE (idempotency_key);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT "UQ_97672ac88f789774dd47f7c8be3" UNIQUE (email);
ALTER TABLE ONLY public.brands
    ADD CONSTRAINT "UQ_b15428f362be2200922952dc268" UNIQUE (slug);
ALTER TABLE ONLY public.users
    ADD CONSTRAINT "UQ_c1b20b2a1883ed106c3e746c25a" UNIQUE (document);
ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT "UQ_e025109230e82925843f2a14c48" UNIQUE (code);
CREATE INDEX "IDX_03a801095cb90cf148e474cfcb" ON public.orders USING btree (status_id);
CREATE INDEX "IDX_0647fd8766cbcf9e34e6c7260c" ON public.coupon_user_usage USING btree (coupon_id);
CREATE INDEX "IDX_1ca7d5228cf9dc589b60243933" ON public.order_status_history USING btree (order_id);
CREATE INDEX "IDX_2df4ca53ecb4cb519dd594105e" ON public.orders USING btree (total_amount);
CREATE INDEX "IDX_3db55e142a0d99d53e7e2ba207" ON public.products USING btree (is_featured);
CREATE INDEX "IDX_4c9fb58de893725258746385e1" ON public.products USING btree (name);
CREATE INDEX "IDX_5bf3e4f8fb2d37554503e87575" ON public.order_status_history USING btree (created_at);
CREATE INDEX "IDX_5d49c245604bbfa780a30ae97d" ON public.admin_audit_logs USING btree (action);
CREATE INDEX "IDX_63fd5f934d682140dc657fa203" ON public.coupon_user_usage USING btree (user_id);
CREATE INDEX "IDX_995d8194c43edfc98838cabc5a" ON public.products USING btree (created_at);
CREATE INDEX "IDX_9a8a82462cab47c73d25f49261" ON public.notifications USING btree (user_id);
CREATE INDEX "IDX_9f724acf4140a0113b84abe2ce" ON public.products USING btree (price_cents);
CREATE INDEX "IDX_a139edf85d191fb20890356d73" ON public.admin_audit_logs USING btree ("adminId");
CREATE INDEX "IDX_b7213c20c1ecdc6597abc8f121" ON public.cart_items USING btree (user_id);
CREATE UNIQUE INDEX "IDX_c7b64ef71899b161423c0d81f3" ON public.status USING btree (name, type);
CREATE INDEX "IDX_c884e321f927d5b86aac7c8f9e" ON public.orders USING btree (created_at);
CREATE INDEX "IDX_f12148ce379462ebbb4d06cc13" ON public.notifications USING btree (is_read);
ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "FK_03a801095cb90cf148e474cfcb7" FOREIGN KEY (status_id) REFERENCES public.status(id);
ALTER TABLE ONLY public.coupon_user_usage
    ADD CONSTRAINT "FK_0647fd8766cbcf9e34e6c7260c1" FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT "FK_145532db85752b29c57d2b7b1f1" FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.products
    ADD CONSTRAINT "FK_1530a6f15d3c79d1b70be98f2be" FOREIGN KEY (brand_id) REFERENCES public.brands(id);
ALTER TABLE ONLY public.order_status_history
    ADD CONSTRAINT "FK_1ca7d5228cf9dc589b60243933c" FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.wishlists
    ADD CONSTRAINT "FK_2662acbb3868b1f0077fda61dd2" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.cart_items
    ADD CONSTRAINT "FK_30e89257a105eab7648a35c7fce" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.order_status_history
    ADD CONSTRAINT "FK_4cc3eef79a174685f67df658c2c" FOREIGN KEY (from_status_id) REFERENCES public.status(id);
ALTER TABLE ONLY public.product_images
    ADD CONSTRAINT "FK_4f166bb8c2bfcef2498d97b4068" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "FK_6284f0f60e4cb96c12ff96f0f15" FOREIGN KEY (coupon_id) REFERENCES public.coupons(id);
ALTER TABLE ONLY public.coupon_user_usage
    ADD CONSTRAINT "FK_63fd5f934d682140dc657fa203e" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.user_addresses
    ADD CONSTRAINT "FK_7a5100ce0548ef27a6f1533a5ce" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT "FK_9263386c35b6b242540f9493b00" FOREIGN KEY (product_id) REFERENCES public.products(id);
ALTER TABLE ONLY public.products
    ADD CONSTRAINT "FK_9a5f6868c96e0069e699f33e124" FOREIGN KEY (category_id) REFERENCES public.categories(id);
ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "FK_9a8a82462cab47c73d25f49261f" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.order_status_history
    ADD CONSTRAINT "FK_9ba005812adffb1048d0cd11b35" FOREIGN KEY (to_status_id) REFERENCES public.status(id);
ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "FK_a922b820eeef29ac1c6800e826a" FOREIGN KEY (user_id) REFERENCES public.users(id);
ALTER TABLE ONLY public.contact_messages
    ADD CONSTRAINT "FK_b0cd3971e2591ed85b6aed561de" FOREIGN KEY (status_id) REFERENCES public.status(id);
ALTER TABLE ONLY public.wishlists
    ADD CONSTRAINT "FK_b5e6331a1a7d61c25d7a25cab8f" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT "FK_b6d94a689dd115cdf01589b9615" FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.cart_items
    ADD CONSTRAINT "FK_b7213c20c1ecdc6597abc8f1212" FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.product_sizes
    ADD CONSTRAINT "FK_b77c486737027396bcfdc0897bf" FOREIGN KEY (size_id) REFERENCES public.sizes(id);
ALTER TABLE ONLY public.shipping_addresses
    ADD CONSTRAINT "FK_d1fbda1ce7dadb95a9b17cd3876" FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;
COMMENT ON COLUMN public.order_items.unit_price IS 'Preço unitário no momento da compra';
COMMENT ON COLUMN public.order_items.total_price IS 'Preço total (quantidade * preço unitário)';
COMMENT ON COLUMN public.products.price_cents IS 'Preço em centavos';
INSERT INTO public.migrations VALUES (1, 1775319070624, 'AddAcceptedTermsToUser1775319070624');
INSERT INTO public.migrations VALUES (2, 1775340058047, 'InitialSchemaFix1775340058047');
INSERT INTO public.migrations VALUES (3, 1775345000000, 'AddPhoneAndCreatedAtToUserAndOrder1775345000000');
INSERT INTO public.migrations VALUES (4, 1775349907579, 'AddAcceptedTermsToOrder1775349907579');
INSERT INTO public.migrations VALUES (5, 1775355000000, 'CentralizeStatus1775355000000');
INSERT INTO public.migrations VALUES (6, 1775360000000, 'AddAwaitingShipmentStatus1775360000000');
INSERT INTO public.migrations VALUES (7, 1775361000000, 'AddOrderStatusHistoryAndTracking1775361000000');
INSERT INTO public.migrations VALUES (8, 1775400000000, 'AddPasswordResetFields1775400000000');
INSERT INTO public.migrations VALUES (9, 1775937436304, 'AddEmailVerificationTable1775937436304');
INSERT INTO public.migrations VALUES (10, 1776301344456, 'AddAddressNumber1776301344456');
INSERT INTO public.migrations VALUES (11, 1776301556603, 'AddAddressReference1776301556603');
INSERT INTO public.migrations VALUES (12, 1776394881146, 'AddNeighborhoodToShippingAddress1776394881146');
INSERT INTO public.migrations VALUES (13, 1777150390000, 'AddIsFeaturedToProducts1777150390000');
INSERT INTO public.migrations VALUES (14, 1777150710000, 'AddCustomizationToProductsAndItems1777150710000');
INSERT INTO public.migrations VALUES (15, 1778891158342, 'AddGaClientIdToOrders1778891158342');
INSERT INTO public.migrations VALUES (16, 1779165566000, 'AddMetaTrackingToOrders1779165566000');
INSERT INTO public.migrations VALUES (17, 1779250000000, 'UpdateClothingSizes1779250000000');
INSERT INTO public.migrations VALUES (18, 1779260000000, 'MergeGggToXg1779260000000');
INSERT INTO public.migrations VALUES (19, 1779270000000, 'CreateCouponsTable1779270000000');
INSERT INTO public.migrations VALUES (20, 1779280000000, 'AddCouponUserUsageTable1779280000000');
INSERT INTO public.migrations VALUES (21, 1779290000000, 'AddMinItemsToCoupons1779290000000');
INSERT INTO public.migrations VALUES (22, 1779300000000, 'AddExpiresAtAndIsActiveToCoupons1779300000000');
INSERT INTO public.migrations VALUES (23, 1779400000000, 'EvolveCouponsTable1779400000000');
INSERT INTO public.migrations VALUES (24, 1779500000000, 'CreateNotificationsAndCartItemsTables1779500000000');
INSERT INTO public.sizes VALUES (1, 'P', 'clothing');
INSERT INTO public.sizes VALUES (2, 'M', 'clothing');
INSERT INTO public.sizes VALUES (3, 'G', 'clothing');
INSERT INTO public.sizes VALUES (4, 'GG', 'clothing');
INSERT INTO public.sizes VALUES (5, 'XG', 'clothing');
INSERT INTO public.sizes VALUES (6, '2XG', 'clothing');
INSERT INTO public.status VALUES (1, 'PENDING', 'Pendente', 'ORDER');
INSERT INTO public.status VALUES (2, 'PROCESSING', 'Processando', 'ORDER');
INSERT INTO public.status VALUES (3, 'PAID', 'Pago', 'ORDER');
INSERT INTO public.status VALUES (4, 'SHIPPED', 'Enviado', 'ORDER');
INSERT INTO public.status VALUES (5, 'DELIVERED', 'Entregue', 'ORDER');
INSERT INTO public.status VALUES (6, 'CANCELLED', 'Cancelado', 'ORDER');
INSERT INTO public.status VALUES (7, 'REFUNDED', 'Reembolsado', 'ORDER');
INSERT INTO public.status VALUES (8, 'AWAITING_SHIPMENT', 'Aguardando Envio', 'ORDER');
INSERT INTO public.status VALUES (101, 'PENDING', 'Novo', 'CONTACT');
INSERT INTO public.status VALUES (102, 'REPLIED', 'Respondido', 'CONTACT');
INSERT INTO public.status VALUES (103, 'CLOSED', 'Fechado', 'CONTACT');
SELECT pg_catalog.setval('public.migrations_id_seq', 24, true);
SELECT pg_catalog.setval('public.sizes_id_seq', 6, true);
