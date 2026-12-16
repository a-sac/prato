CREATE TABLE "food_prefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"doc" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "food_prefs_person_id_key" UNIQUE("person_id"),
	CONSTRAINT "food_prefs_rev_check" CHECK ("food_prefs"."rev" >= 0),
	CONSTRAINT "food_prefs_doc_check" CHECK (jsonb_typeof("food_prefs"."doc") = 'object')
);
--> statement-breakpoint
ALTER TABLE "food_prefs" ADD CONSTRAINT "food_prefs_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;