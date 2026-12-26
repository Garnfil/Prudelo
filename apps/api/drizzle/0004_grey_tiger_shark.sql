CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" varchar(24) NOT NULL,
	"model" varchar(80) NOT NULL,
	"month" date NOT NULL,
	"reserved_micros" bigint NOT NULL,
	"actual_micros" bigint,
	"input_tokens" integer,
	"output_tokens" integer,
	"status" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_request_id_unique" UNIQUE("request_id")
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_month" ON "ai_usage" USING btree ("month");--> statement-breakpoint
CREATE INDEX "ai_usage_owner_month" ON "ai_usage" USING btree ("user_id","month");