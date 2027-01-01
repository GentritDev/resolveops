from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from urllib.parse import urlparse

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from starlette.concurrency import run_in_threadpool


@dataclass(frozen=True)
class Actor:
    id: str
    email: str = ""
    role: str | None = None
    organization_id: str = ""


def _csv(name: str) -> set[str]:
    return {value.strip() for value in os.environ.get(name, "").split(",") if value.strip()}


@lru_cache(maxsize=8)
def _jwks_client(url: str) -> PyJWKClient:
    return PyJWKClient(url, cache_keys=True)


def verify_clerk_token(token: str) -> Actor:
    issuer = os.environ.get("CLERK_ISSUER", "").rstrip("/")
    jwks_url = os.environ.get("CLERK_JWKS_URL", "")
    authorized_parties = _csv("CLERK_AUTHORIZED_PARTIES")
    if not issuer or not jwks_url or not authorized_parties:
        raise HTTPException(status_code=503, detail="Clerk issuer, JWKS, and authorized-party allowlists must be configured.")
    parsed = urlparse(jwks_url)
    if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1"}:
        raise HTTPException(status_code=503, detail="CLERK_JWKS_URL must use HTTPS.")
    try:
        signing_key = _jwks_client(jwks_url).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=issuer,
            options={"require": ["sub", "exp"], "verify_aud": False},
        )
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=401, detail="Clerk session has expired.") from exc
    except (jwt.PyJWTError, Exception) as exc:
        raise HTTPException(status_code=401, detail="Invalid Clerk bearer token.") from exc

    actor_id = claims.get("sub")
    if not isinstance(actor_id, str) or not actor_id:
        raise HTTPException(status_code=401, detail="Clerk token has no subject.")
    azp = claims.get("azp")
    if not isinstance(azp, str) or azp not in authorized_parties:
        raise HTTPException(status_code=401, detail="Clerk token is not authorized for this application origin.")

    public_metadata = claims.get("public_metadata")
    role = claims.get("role") or claims.get("org_role")
    if not role and isinstance(public_metadata, dict):
        role = public_metadata.get("role")
    role = role if isinstance(role, str) else None

    email = claims.get("email")
    return Actor(id=actor_id, email=email if isinstance(email, str) else "", role=role)


clerk_bearer = HTTPBearer(auto_error=False, scheme_name="ClerkBearer")


async def _apply_workspace_membership(request: Request, actor: Actor) -> Actor:
    # Authorization is derived from server-side organization membership, never
    # from an organization identifier supplied by the client.
    pool = getattr(request.app.state, "pool", None)
    if pool is None or not hasattr(pool, "acquire"):
        raise HTTPException(status_code=503, detail="Workspace membership storage is unavailable.")
    async with pool.acquire() as connection:
        row = await connection.fetchrow(
            """SELECT m.organization_id, m.role, m.email
               FROM public.organization_members m
               WHERE m.user_id = $1 LIMIT 1""",
            actor.id,
        )
    if not row:
        raise HTTPException(
            status_code=403,
            detail="Your account is not a member of a workspace yet. Create or join a workspace in the ResolveOps dashboard.",
        )
    return Actor(
        id=actor.id,
        email=actor.email or row["email"],
        role=row["role"],
        organization_id=str(row["organization_id"]),
    )


async def require_operator(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(clerk_bearer),
) -> Actor:
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(status_code=401, detail="A Clerk bearer token is required.")
    token = credentials.credentials.strip()
    verifier = getattr(request.app.state, "token_verifier", None)
    if verifier is not None:
        result = verifier(token)
        actor = await result if hasattr(result, "__await__") else result
    else:
        try:
            actor = await run_in_threadpool(verify_clerk_token, token)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=401, detail="Unable to verify Clerk bearer token.") from exc
    return await _apply_workspace_membership(request, actor)
