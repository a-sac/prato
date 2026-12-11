CREATE TABLE "household_product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"name" text,
	"aisle" text,
	"freq" real DEFAULT 0 NOT NULL,
	"last_week" date,
	"every_weeks" smallint,
	"recurring_qty" real,
	"recurring_from" date,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "household_product_household_key" UNIQUE("household_id","item_key"),
	CONSTRAINT "household_product_item_key_check" CHECK ("household_product"."item_key" ~ '^(food|name):'),
	CONSTRAINT "household_product_custom_check" CHECK (("household_product"."name" IS NULL) = ("household_product"."aisle" IS NULL) AND ("household_product"."name" IS NULL OR "household_product"."item_key" LIKE 'name:%')),
	CONSTRAINT "household_product_freq_check" CHECK ("household_product"."freq" >= 0),
	CONSTRAINT "household_product_recurring_check" CHECK (("household_product"."every_weeks" IS NULL) = ("household_product"."recurring_qty" IS NULL) AND ("household_product"."every_weeks" IS NULL) = ("household_product"."recurring_from" IS NULL)),
	CONSTRAINT "household_product_every_weeks_check" CHECK ("household_product"."every_weeks" IN (1, 2, 4)),
	CONSTRAINT "household_product_recurring_qty_check" CHECK ("household_product"."recurring_qty" > 0)
);
--> statement-breakpoint
ALTER TABLE "household_product" ADD CONSTRAINT "household_product_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;