CREATE TABLE "price_point" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"store_product_id" uuid NOT NULL,
	"price_cents" integer NOT NULL,
	"observed_on" date NOT NULL,
	"source" text NOT NULL,
	"confidence" text NOT NULL,
	"promo_until" date,
	"promo_min_packs" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_point_price_check" CHECK ("price_point"."price_cents" BETWEEN 1 AND 100000),
	CONSTRAINT "price_point_source_check" CHECK ("price_point"."source" IN ('manual', 'receipt', 'claude', 'web')),
	CONSTRAINT "price_point_confidence_check" CHECK ("price_point"."confidence" IN ('high', 'medium', 'low')),
	CONSTRAINT "price_point_promo_check" CHECK (("price_point"."promo_until" IS NULL) = ("price_point"."promo_min_packs" IS NULL) AND ("price_point"."promo_until" IS NULL OR "price_point"."promo_until" >= "price_point"."observed_on") AND ("price_point"."promo_min_packs" IS NULL OR "price_point"."promo_min_packs" BETWEEN 1 AND 10))
);
--> statement-breakpoint
CREATE TABLE "store" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_household_name_key" UNIQUE("household_id","name_key"),
	CONSTRAINT "store_id_household_key" UNIQUE("id","household_id"),
	CONSTRAINT "store_name_check" CHECK (char_length("store"."name") BETWEEN 1 AND 40),
	CONSTRAINT "store_name_key_check" CHECK (char_length("store"."name_key") >= 1)
);
--> statement-breakpoint
CREATE TABLE "store_product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"unit" text NOT NULL,
	"pack_size" real NOT NULL,
	"loose" boolean DEFAULT false NOT NULL,
	"label" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_product_variant_key" UNIQUE("store_id","item_key","unit","pack_size","loose"),
	CONSTRAINT "store_product_id_household_key" UNIQUE("id","household_id"),
	CONSTRAINT "store_product_item_key_check" CHECK ("store_product"."item_key" ~ '^(food|name):'),
	CONSTRAINT "store_product_unit_check" CHECK ("store_product"."unit" IN ('g', 'ml', 'unit')),
	CONSTRAINT "store_product_pack_size_check" CHECK ("store_product"."pack_size" > 0),
	CONSTRAINT "store_product_label_check" CHECK (char_length("store_product"."label") <= 80)
);
--> statement-breakpoint
ALTER TABLE "price_point" ADD CONSTRAINT "price_point_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_point" ADD CONSTRAINT "price_point_store_product_fkey" FOREIGN KEY ("store_product_id","household_id") REFERENCES "public"."store_product"("id","household_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store" ADD CONSTRAINT "store_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product" ADD CONSTRAINT "store_product_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product" ADD CONSTRAINT "store_product_store_fkey" FOREIGN KEY ("store_id","household_id") REFERENCES "public"."store"("id","household_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_point_product_observed_idx" ON "price_point" USING btree ("store_product_id","observed_on" DESC NULLS LAST);