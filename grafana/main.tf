terraform {
  required_version = "~> 1.17"

  cloud {
    organization = "willsawyerrrr-dev"

    workspaces {
      name = "nest-grafana"
    }
  }

  required_providers {
    grafana = {
      source  = "grafana/grafana"
      version = "~> 5.3"
    }
  }
}

# `auth` comes from `GRAFANA_AUTH`.
provider "grafana" {
  url = "https://willsawyerrrrdev.grafana.net"
}

# Every `service.name` Nest sends telemetry as, in namespace `nest`. The PWA's
# Faro app lives in platform's `terraform/grafana`.
locals {
  services = {
    "mcp-server"               = "server"
    "edge-functions"           = "server"
    "ios"                      = "native"
    "macos"                    = "native"
    "ios-share"                = "native"
    "macos-share"              = "native"
    "ios-notification-content" = "native"
  }
}

module "service" {
  source   = "git::https://github.com/willsawyerrrr/platform.git//terraform/modules/grafana-service?ref=main"
  for_each = local.services

  service_namespace = "nest"
  service_name      = each.key
  kind              = each.value
  folder_uid        = "services"
}

module "app" {
  source = "git::https://github.com/willsawyerrrr/platform.git//terraform/modules/grafana-app?ref=main"

  service_namespace = "nest"
  title             = "Nest"
  services          = local.services
  faro_app          = { name = "nest-pwa", id = "741" }
  folder_uid        = "services"
}
