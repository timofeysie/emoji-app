aws_region  = "ap-southeast-2"
environment = "staging"

certificate_domain_name  = "emoji-staging.kogs.link"
route53_hosted_zone_name = "kogs.link"

# LandGrab players open this. It gets built into the installed apps, so keep it stable.
land_grab_domain_name = "landgrab.kogs.link"

# Pinned to the immutable tag created in pre-T0. CI in T8 will switch
# to digest pinning.
image_uri = "100641718971.dkr.ecr.ap-southeast-2.amazonaws.com/emoji-app:staging-2026-11-15a"

# Flipped to true after creating emoji-app/staging/openai-api-key in
# Secrets Manager (see pre-T0 gap #1, resolved before T5).
openai_secret_enabled = true

# The xAPI LRS (Veracity `dev` store, shared with local dev). Flip to true
# after creating emoji-app/staging/xapi-lrs in Secrets Manager (see
# docs/terraform/workflow.md → Staging LRS). Until then the server answers 503
# for Players → detail, YALLA progress and xAPI export.
lrs_secret_enabled = true

# Cognito values mirror task definition revision 1, which was registered
# manually before T5. Centralising them in tfvars means a future Cognito
# rotation is a one-line change here, not a console click.
cognito_region        = "ap-southeast-2"
cognito_user_pool_id  = "ap-southeast-2_Myj579Wg2"
cognito_app_client_id = "7d0kjtsi0h8kjhk2fg1ee64h55"

# Cost controls for personal/side-project use.
# 256 CPU units (0.25 vCPU) + 512 MB is the minimum Fargate size and reduces
# ECS spend from ~$45/mo to ~$4/mo. Raise to 1024/3072 if performance suffers.
task_cpu    = "256"
task_memory = "512"

# Container Insights adds ~$6-8/mo in CloudWatch metric charges for a single
# staging task. Disable until observability is needed for active development.
enable_container_insights = false
