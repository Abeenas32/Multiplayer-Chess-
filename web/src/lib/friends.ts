import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useToast } from "../components/ui/toastContext";
import { post, request, useUser } from "./api";
import { isGuest } from "./format";
import { errorText } from "./http";
import type { Bucket } from "./protocol";
import { useUserId } from "./session";

export interface Person {
  id: string;
  username: string;
}

export interface FriendLists {
  friends: (Person & { online: boolean })[];
  incoming: Person[];
  outgoing: Person[];
}

export interface Room {
  code: string;
  host: Person;
  timeControl: Bucket;
  hostOnline: boolean;
  gameId: string | null;
}

/** Guests have no friends list, so this stays empty for them. */
export function useFriends() {
  const me = useUser(useUserId());
  return useQuery({
    queryKey: ["friends"],
    queryFn: () => request<FriendLists>("/friends"),
    enabled: me.data !== undefined && !isGuest(me.data.username),
    // Changes arrive over the socket; this covers one we missed.
    refetchInterval: 60_000,
  });
}

/** Send, accept, or remove, then show the list as the server has it. */
export function useFriendAction() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (action: { add: { username: string } | { userId: string } } | { accept: string } | { remove: string }) => {
      if ("add" in action) return post("/friends/requests", action.add, true);
      if ("accept" in action) return post(`/friends/${action.accept}/accept`, {}, true);
      return request(`/friends/${action.remove}`, { method: "DELETE" });
    },
    onError: (error) => toast(errorText(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["friends"] }),
  });
}

export const useRoom = (code: string) =>
  useQuery({
    queryKey: ["room", code],
    queryFn: () => request<Room>(`/rooms/${code}`),
    refetchInterval: (query) => (query.state.error ? false : 5_000),
    staleTime: 0,
  });

export const joinRoom = (code: string) => post<{ gameId: string }>(`/rooms/${code}/join`, {}, true);
export const declineRoom = (code: string) => post(`/rooms/${code}/decline`, {}, true);
export const closeRoom = (code: string) => request(`/rooms/${code}`, { method: "DELETE" });

/** Opens a room, inviting a friend to it if given, and goes there to wait. */
export function useCreateRoom() {
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: { timeControl: Bucket; friendId?: string }) => post<Room>("/rooms", body, true),
    onSuccess: (room, { friendId }) =>
      void navigate(`/room/${room.code}`, { state: { invited: friendId !== undefined } }),
    onError: (error) => toast(errorText(error)),
  });
}
