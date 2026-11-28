"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect } from "react";

export default function TenantIndex() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  useEffect(() => {
    router.replace(`/t/${id}/inbox`);
  }, [id, router]);
  return null;
}
