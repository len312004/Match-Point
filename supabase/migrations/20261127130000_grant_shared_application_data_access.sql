grant select on table
  public.courts,
  public.venue_settings,
  public.special_date_overrides,
  public.open_play_sessions,
  public.loyalty_program_settings
to anon, authenticated;

grant select, insert, update, delete on table
  public.courts,
  public.venue_settings,
  public.special_date_overrides,
  public.bookings,
  public.booking_admin_notes,
  public.booking_holds,
  public.open_play_sessions,
  public.open_play_players,
  public.open_play_holds,
  public.loyalty_memberships,
  public.loyalty_program_settings
to authenticated;

grant all on table
  public.courts,
  public.venue_settings,
  public.special_date_overrides,
  public.bookings,
  public.booking_admin_notes,
  public.booking_holds,
  public.open_play_sessions,
  public.open_play_players,
  public.open_play_holds,
  public.loyalty_memberships,
  public.loyalty_program_settings
to service_role;
