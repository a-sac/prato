CREATE TABLE "shopping_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"list_id" uuid,
	"item_key" text NOT NULL,
	"name" text NOT NULL,
	"aisle" text NOT NULL,
	"unit" text NOT NULL,
	"qty" real,
	"packs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cooked" boolean DEFAULT false NOT NULL,
	"to_check" boolean DEFAULT false NOT NULL,
	"from_meal" boolean DEFAULT false NOT NULL,
	"from_recurring" boolean DEFAULT false NOT NULL,
	"uses" text[] DEFAULT '{}'::text[] NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"checked_at" double precision DEFAULT 0 NOT NULL,
	"at_home" boolean DEFAULT false NOT NULL,
	"at_home_at" double precision DEFAULT 0 NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	"removed_at" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopping_item_item_key_check" CHECK ("shopping_item"."item_key" ~ '^(food|name):'),
	CONSTRAINT "shopping_item_qty_check" CHECK ("shopping_item"."qty" > 0),
	CONSTRAINT "shopping_item_origin_check" CHECK (("shopping_item"."list_id" IS NULL) = (NOT "shopping_item"."from_meal" AND NOT "shopping_item"."from_recurring") AND ("shopping_item"."list_id" IS NOT NULL OR "shopping_item"."qty" IS NULL)),
	CONSTRAINT "shopping_item_uses_check" CHECK (cardinality("shopping_item"."uses") <= 50 AND (cardinality("shopping_item"."uses") = 0 OR "shopping_item"."from_meal")),
	CONSTRAINT "shopping_item_register_check" CHECK ("shopping_item"."checked_at" >= 0 AND "shopping_item"."at_home_at" >= 0 AND "shopping_item"."removed_at" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shopping_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"start" date NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"source_stamp" text DEFAULT '' NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopping_list_household_start_key" UNIQUE("household_id","start"),
	CONSTRAINT "shopping_list_id_household_key" UNIQUE("id","household_id"),
	CONSTRAINT "shopping_list_rev_check" CHECK ("shopping_list"."rev" >= 0)
);
--> statement-breakpoint
ALTER TABLE "shopping_item" ADD CONSTRAINT "shopping_item_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_item" ADD CONSTRAINT "shopping_item_list_fkey" FOREIGN KEY ("list_id","household_id") REFERENCES "public"."shopping_list"("id","household_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_list" ADD CONSTRAINT "shopping_list_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_item_list_key_unit_idx" ON "shopping_item" USING btree ("list_id","item_key","unit") WHERE "shopping_item"."list_id" IS NOT NULL;